import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  NAMED,
  NAMING_STATEMENT,
  NEW_STATEMENT,
  PERSON,
  STATEMENT,
  donorTermsOf,
  missionaryWordsKit,
  statementTerms,
} from "./al695-missionary-words-harness";
import { pageSends } from "./page-sends";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  endClean,
  inTx,
  outcomeOf,
  pidOf,
  requiredFixture,
  secondEntityBinding,
  signedInStep,
  staff,
  twoSessions,
  worker,
} from "./wp8a-rest2a-harness";
import { earlierShownTerms } from "../../packages/api/donate/release-before-missionary-words";
import {
  NAMES,
  NOT_CAPTURED,
  missionGiftsKit,
} from "./al695-mission-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words an organization gives everyone who gives toward a missionary (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      kit,
      mission,
      withStatement,
      digestOn,
      nowOrdinary,
      nowMissionarys,
      giving,
      guestTerms,
      guestConfig,
      refusalOf,
    } = missionGiftsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    it.each([
      { way: kit.ways[0], retry: false },
      { way: kit.ways[2], retry: true },
    ])(
      "takes the guest recipient and statement together for $way.way (retry after terms_changed: $retry)",
      ({ way, retry }) =>
        inTx(db, async () => {
          const w = await withStatement();
          const key = randomUUID();
          const targets = [{ fund: w.water }];
          const lines = giving(targets);

          if (retry) {
            const shown = await kit.shownOn(w.hosts.site, targets);
            await kit.rows(
              "update public.funds set public_note='Pumps' where id=$1",
              [w.water],
            );
            await kit.refusedAsChanged(way, w, { key, lines, shown });
          }

          const response = await guestConfig(w, async () => {
            await kit.rows(
              "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
              [w.water, w.ada],
            );
          });

          const config = z
            .object({
              recipientName: z.string().nullable(),
              fundTerms: z.tuple([
                z.object({
                  missionary: z.literal(true),
                  text: z.literal(STATEMENT),
                  lines: z.tuple([z.literal(1)]),
                  digest: z.string(),
                }),
              ]),
            })
            .parse(await response.json());

          await expect(
            kit.given(way, w, { key, lines, shown: config.fundTerms }),
          ).resolves.toMatchObject({
            terms: [statementTerms(w.A.entity, config.fundTerms[0].digest)],
          });
          expect(config.recipientName).toBe("Ada in the field");
        }),
    );

    it("withdraws the whole guest answer when the Fund is hidden after admission", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const response = await guestConfig(w, async () => {
          await kit.rows(
            "update public.funds set public_visibility='hidden' where id=$1",
            [w.water],
          );
        });

        expect(response.status).toBe(503);
        await expect(response.json()).resolves.toEqual({
          error: "giving_unavailable",
        });
      }));

    it("limits the combined answer to the website and its own targets, and uses only the restricted worker's public alias", () =>
      inTx(db, async () => {
        const w = await withStatement();
        const targets = { with_config: [{ fund_id: w.fundOfBen }] };
        const words = await kit.savedOn(w.hosts.site, [{ fund: w.fundOfBen }]);

        await expect(
          guestTerms(w.hosts.site, targets, w.hostsB.siteId),
        ).resolves.toEqual({
          connected_account_id: w.A.account,
          way_back_host: null,
          recipient_name: "Field partner",
          fund_terms: words,
        });

        for (const host of [
          w.hostsB.site,
          w.hosts.home,
          "unknown.example.test",
        ]) {
          await expect(
            guestTerms(host, targets, w.hosts.siteId),
          ).resolves.toBeNull();
        }

        const mixed = {
          with_config: [...targets.with_config, { fund_id: w.B.fund }],
        };

        await expect(guestTerms(w.hosts.site, mixed, null)).resolves.toBeNull();
      }));

    it("shows the statement for a missionary and for a Fund that stands for one, without saying whom", () =>
      inTx(db, async () => {
        const w = await mission();
        const targets = [{ missionary: w.ada }, { fund: w.fundOfBen }];

        for (const target of targets) {
          await expect(kit.savedOn(w.hosts.site, [target])).resolves.toEqual(
            [],
          );
        }

        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
        const text = JSON.stringify(STATEMENT);

        const shown = [
          {
            missionary: true,
            text: STATEMENT,
            reference: {
              kind: "checkout_missionary_terms",
              version: 1,
              legal_entity_id: w.A.entity,
              statement_version: 1,
            },
            digest: createHash("sha256")
              .update(
                `{"text": ${text}, "reference": {"kind": "checkout_missionary_terms", "version": 1, "legal_entity_id": "${w.A.entity}", "statement_version": 1}}`,
              )
              .digest("hex"),
          },
        ];

        for (const asked of [...targets.map((target) => [target]), targets]) {
          await expect(kit.savedOn(w.hosts.site, asked)).resolves.toEqual(
            shown.map((words) => ({
              ...words,
              lines: asked.map((_, index) => index + 1),
            })),
          );
        }

        const withWater = await kit.savedOn(w.hosts.site, [
          { fund: w.water },
          { missionary: w.ben },
          { fund: w.fundOfBen },
          { missionary: w.ada },
          { fund: w.water },
          { missionary: w.ben },
        ]);

        expect(withWater).toMatchObject([
          { fund_id: w.water },
          { ...shown[0], lines: [2, 3, 4, 6] },
        ]);
        expect(withWater).toHaveLength(2);
        expect(JSON.stringify(withWater)).not.toMatch(NAMES);
      }));

    it("answers a signed-in checkout with the same words", () =>
      inTx(db, async () => {
        const w = await withStatement();

        for (const target of [
          { missionary: w.ben },
          { fund: w.fundOfBen },
        ] as const) {
          const config = outcomeOf(
            await signedInStep(
              db,
              {
                host: w.hosts.home,
                actor: w.actor,
                lines: [{ ...target, amount: 2500 }],
              },
              "config",
              {
                targets: [
                  "fund" in target
                    ? { fund_id: target.fund }
                    : { missionary_id: target.missionary },
                ],
              },
            ),
          );

          expect(config.fund_terms).toEqual(
            await kit.savedOn(w.hosts.site, [target]),
          );
          expect(JSON.stringify(config.fund_terms)).toContain(
            "how all gifts are used",
          );
          expect(JSON.stringify(config)).not.toMatch(/Rest1 worker/);
        }
      }));

    it("keeps the signed-in recipient and words together when a Fund starts standing for a missionary during config", () =>
      twoSessions(db, ADMIN_URL, async (writer, reader, { A }, hosts) => {
        const admin = await staff(db, A, "admin");
        const giver = await kit.newGiver(A);
        const ada = await worker(db, A, "standard", "Ada in the field");
        const fund = await kit.fundOf(A);

        const config = () =>
          signedInStep(
            reader,
            {
              host: hosts.home,
              actor: {
                user_id: giver.user,
                email: giver.email,
                email_confirmed: true,
              },
              lines: [{ fund, amount: 2500 }],
            },
            "config",
            { targets: [{ fund_id: fund }] },
          );

        await writer.query("begin");
        await missionaryWordsKit(writer).saveStatement(
          admin,
          A.entity,
          STATEMENT,
        );
        await writer.query("commit");

        await writer.query("begin");
        await writer.query(
          "lock table public.payment_account_bindings in access exclusive mode",
        );
        await reader.query("begin");
        const pid = await pidOf(reader);
        const pending = config();
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await writer.query(
          "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
          [fund, ada],
        );
        await writer.query("commit");

        expect(outcomeOf(await pending)).toMatchObject({
          recipient_name: "Clean water",
          fund_terms: [
            { fund_id: fund, text: "Clean water\nWells in the north" },
          ],
        });
        expect(outcomeOf(await config())).toMatchObject({
          recipient_name: "Ada in the field",
          fund_terms: [{ missionary: true, lines: [1], text: STATEMENT }],
        });
        await reader.query("rollback");
      }));

    it("shows each legal entity's own statement, and none of another organization", () =>
      inTx(db, async () => {
        const w = await withStatement();
        await secondEntityBinding(db, w.A);

        const other = await worker(
          db,
          { ...w.A, entity: w.A.otherEntity },
          "standard",
        );

        const theirs = await worker(db, w.B, "standard");

        await expect(
          kit.savedOn(w.hosts.site, [{ missionary: other }]),
        ).resolves.toEqual([]);
        await expect(
          kit.savedOn(w.hostsB.site, [{ missionary: theirs }]),
        ).resolves.toEqual([]);

        await kit.saveStatement(w.admin, w.A.otherEntity, NEW_STATEMENT);
        await expect(
          kit.savedOn(w.hosts.site, [{ missionary: other }]),
        ).resolves.toMatchObject([
          {
            text: NEW_STATEMENT,
            reference: { legal_entity_id: w.A.otherEntity },
          },
        ]);
        await expect(
          kit.savedOn(w.hosts.site, [{ missionary: w.ada }]),
        ).resolves.toMatchObject([{ text: STATEMENT }]);

        for (const host of ["unknown.example.test", w.hostsB.site]) {
          await expect(
            kit.savedOn(host, [{ missionary: w.ada }]),
          ).resolves.toBeNull();
        }
      }));

    describe.each(kit.ways)("$way", (way) => {
      it("keeps the same words for every missionary, beside the words of a Fund", () =>
        inTx(db, async () => {
          const w = await withStatement();

          const targets = [
            { missionary: w.ada },
            { fund: w.water },
            { missionary: w.ben },
            { fund: w.fundOfBen },
          ];

          const shown = await kit.shownOn(w.hosts.site, targets);
          expect(shown).toHaveLength(2);

          const gift = await kit.given(way, w, {
            lines: targets.map((target) => ({ ...target, cents: 2500 })),
            shown,
          });

          const words = statementTerms(
            w.A.entity,
            requiredFixture(shown[0]).digest,
          );

          expect(gift.terms).toMatchObject([
            words,
            {
              state: "captured",
              text: "Clean water\nWells in the north",
              reference: { kind: "checkout_fund_terms", fund_id: w.water },
            },
            words,
            words,
          ]);

          const [ada, , ben, fundOfBen] = gift.terms;

          for (const line of [ada, ben, fundOfBen]) {
            expect({ ...line, evidence: null }).toEqual({
              ...words,
              evidence: null,
            });
          }

          expect(JSON.stringify([shown, gift])).not.toMatch(NAMES);
        }));

      it("saves nothing when the words changed after the donor saw them, and takes the same gift with the new ones", () =>
        inTx(db, async () => {
          const w = await withStatement();
          const target = { missionary: w.ada };
          const lines = [{ ...target, cents: 2500 }];
          const key = randomUUID();
          const shown = await kit.shownOn(w.hosts.site, [target]);
          await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
          await kit.refusedAsChanged(way, w, { lines, shown, key });

          const now = await kit.shownOn(w.hosts.site, [target]);

          await expect(
            kit.given(way, w, { lines, shown: now, key }),
          ).resolves.toMatchObject({
            outcome: "created",
            terms: [
              statementTerms(w.A.entity, requiredFixture(now[0]).digest, {
                text: NEW_STATEMENT,
                version: 2,
              }),
            ],
          });
        }));

      it("saves nothing when the statement was cleared while the page was open, and then takes the gift without words", () =>
        inTx(db, async () => {
          const w = await withStatement();
          const target = { fund: w.fundOfBen };
          const lines = [{ ...target, cents: 2500 }];
          const shown = await kit.shownOn(w.hosts.site, [target]);
          await kit.saveStatement(w.admin, w.A.entity, "");
          await expect(kit.savedOn(w.hosts.site, [target])).resolves.toEqual(
            [],
          );
          await kit.refusedAsChanged(way, w, { lines, shown });

          const { terms } = await kit.given(way, w, { lines });
          expect(terms).toMatchObject([NOT_CAPTURED]);
          expect(terms[0]).not.toHaveProperty("text");
        }));

      it("takes a gift from a page that sends no digest as not captured", () =>
        inTx(db, async () => {
          const w = await withStatement();

          const { terms } = await kit.given(way, w, {
            lines: [
              { missionary: w.ada, cents: 2500 },
              { fund: w.fundOfBen, cents: 2500 },
            ],
          });

          expect(terms).toMatchObject([NOT_CAPTURED, NOT_CAPTURED]);

          for (const line of terms) {
            expect(line).not.toHaveProperty("text");
            expect(line).toHaveProperty("evidence");
          }
        }));

      it("refuses the words of another legal entity, another organization or an earlier version", () =>
        inTx(db, async () => {
          const w = await withStatement();

          const earlier = await digestOn(w.hosts.site, { missionary: w.ada });
          await kit.saveStatement(w.admin, w.A.entity, "");
          await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

          await secondEntityBinding(db, w.A);
          await kit.saveStatement(w.admin, w.A.otherEntity, STATEMENT);
          await kit.saveStatement(w.adminB, w.B.entity, STATEMENT);

          const elsewhere = await digestOn(w.hosts.site, {
            missionary: await worker(
              db,
              { ...w.A, entity: w.A.otherEntity },
              "standard",
            ),
          });

          const theirs = await digestOn(w.hostsB.site, {
            missionary: await worker(db, w.B, "standard"),
          });

          const own = await digestOn(w.hosts.site, { missionary: w.ada });
          expect(new Set([earlier, elsewhere, theirs, own]).size).toBe(4);

          const words = {
            missionary: true,
            text: STATEMENT,
            lines: [1],
          } as const;

          for (const digest of [earlier, elsewhere, theirs]) {
            await kit.refusedAsChanged(way, w, {
              lines: [{ missionary: w.ada, cents: 2500 }],
              shown: [{ ...words, digest }],
            });
          }

          await kit.refusedAsChanged(way, w, {
            lines: [{ fund: w.water, cents: 2500 }],
            shown: [{ ...words, digest: own }],
          });
        }));

      it("answers a repeated request with the same gift and the words it kept, also after a change", () =>
        inTx(db, async () => {
          const w = await withStatement();
          const target = { missionary: w.ben };
          const shown = await kit.shownOn(w.hosts.site, [target]);

          const request = {
            lines: [{ ...target, cents: 2500 }],
            shown,
            key: randomUUID(),
          };

          const first = await kit.given(way, w, request);
          await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
          const reloaded = await kit.shownOn(w.hosts.site, [target]);
          expect(reloaded).not.toEqual(shown);
          const before = await kit.everythingSaved(w.A.tenant);

          const elsewhere = shown.map((words) => ({ ...words, lines: [2] }));

          for (const again of [shown, reloaded, elsewhere, undefined]) {
            await expect(
              kit.given(way, w, { ...request, shown: again }),
            ).resolves.toEqual({ ...first, outcome: "replayed" });
          }

          await expect(kit.everythingSaved(w.A.tenant)).resolves.toEqual(
            before,
          );
        }));

      it("gives no words while the statement names a person who was withheld since, keeps those of earlier gifts, and gives them again afterwards", () =>
        inTx(db, async () => {
          const w = await mission();

          const taylor = await addMissionary(db, w.A, PERSON, {
            alias: "Field partner",
          });

          await kit.saveStatement(w.admin, w.A.entity, NAMING_STATEMENT);
          const targets = [{ missionary: w.ada }, { fund: w.water }];
          const lines = giving(targets);
          const shown = await kit.shownOn(w.hosts.site, targets);

          const captured = [
            { state: "captured", text: NAMING_STATEMENT },
            { state: "captured", text: "Clean water\nWells in the north" },
          ];

          const earlier = await kit.given(way, w, { lines, shown });
          expect(earlier.terms).toMatchObject(captured);

          await kit.setLevel(taylor, "restricted");
          const now = await kit.shownOn(w.hosts.site, targets);
          expect(now).toEqual([shown[1]]);
          await kit.refusedAsChanged(way, w, { lines, shown });

          const without = await kit.given(way, w, { lines, shown: now });
          expect(without.terms).toMatchObject([NOT_CAPTURED, captured[1]]);
          expect(JSON.stringify(without)).not.toMatch(NAMED);
          expect((await way.terms(earlier.id)).map(donorTermsOf)).toEqual(
            earlier.terms,
          );

          await kit.setLevel(taylor, "standard");
          await expect(kit.shownOn(w.hosts.site, targets)).resolves.toEqual(
            shown,
          );
          await expect(
            kit.given(way, w, { lines, shown }),
          ).resolves.toMatchObject({ terms: captured });
        }));

      it.each([
        ["with a public note", "The school", "captured"],
        ["without one", null, "not_captured"],
      ])(
        "saves nothing when a Fund %s no longer stands for a missionary, also beside a line that still does",
        (_, note, state) =>
          inTx(db, async () => {
            const w = await withStatement();
            const targets = [{ missionary: w.ada }, { fund: w.fundOfBen }];
            const lines = giving(targets);
            const shown = await kit.shownOn(w.hosts.site, targets);
            await nowOrdinary(w.fundOfBen, note);
            await kit.refusedAsChanged(way, w, { lines, shown });

            const now = await kit.shownOn(w.hosts.site, targets);

            await expect(
              kit.given(way, w, { lines, shown: now }),
            ).resolves.toMatchObject({
              terms: [{ state: "captured", text: STATEMENT }, { state }],
            });
          }),
      );

      it("asks again when a Fund with words of its own came to stand for a missionary, and claims nothing for one that had none", () =>
        inTx(db, async () => {
          const w = await withStatement();
          const quiet = await kit.fundOf(w.A, { name: "Quiet", note: null });
          const loud = [{ missionary: w.ada }, { fund: w.water }];
          const silent = [{ missionary: w.ada }, { fund: quiet }];
          const shownLoud = await kit.shownOn(w.hosts.site, loud);
          const shownSilent = await kit.shownOn(w.hosts.site, silent);
          expect(shownLoud).toMatchObject([
            { missionary: true, lines: [1] },
            { fundId: w.water },
          ]);
          expect(shownSilent).toMatchObject([{ missionary: true, lines: [1] }]);
          await nowMissionarys(w.water, w.ben);
          await nowMissionarys(quiet, w.ben);

          await kit.refusedAsChanged(way, w, {
            lines: giving(loud),
            shown: shownLoud,
          });

          const now = await kit.shownOn(w.hosts.site, loud);
          expect(now).toMatchObject([{ missionary: true, lines: [1, 2] }]);
          await expect(
            kit.given(way, w, { lines: giving(loud), shown: now }),
          ).resolves.toMatchObject({
            terms: [{ text: STATEMENT }, { text: STATEMENT }],
          });
          await expect(
            kit.given(way, w, { lines: giving(silent), shown: shownSilent }),
          ).resolves.toMatchObject({
            terms: [{ state: "captured", text: STATEMENT }, NOT_CAPTURED],
          });
        }));

      it("keeps the statement only on the lines for which the page showed it, and refuses a line that the gift doesn't have", () =>
        inTx(db, async () => {
          const w = await withStatement();
          const targets = [{ missionary: w.ada }, { missionary: w.ben }];
          const lines = giving(targets);

          const on = async (places: number[]) =>
            (await kit.shownOn(w.hosts.site, targets)).map((words) => ({
              ...words,
              lines: places,
            }));

          await kit.refusedAsChanged(way, w, {
            lines,
            shown: await on([1, 3]),
          });
          await expect(
            kit.given(way, w, { lines, shown: await on([2]) }),
          ).resolves.toMatchObject({
            terms: [NOT_CAPTURED, { state: "captured", text: STATEMENT }],
          });
        }));

      it("keeps the words of a Fund when a server of the release before takes the gift", () =>
        inTx(db, async () => {
          const w = await withStatement();
          const targets = [{ missionary: w.ada }, { fund: w.water }];

          const { terms } = await kit.given(way, w, {
            lines: giving(targets),
            shown: earlierShownTerms.parse(
              pageSends(await kit.shownOn(w.hosts.site, targets)).fundTerms,
            ),
          });

          expect(terms).toMatchObject([
            NOT_CAPTURED,
            { state: "captured", text: "Clean water\nWells in the north" },
          ]);
        }));
    });

    it("tells a signed-in checkout and the page of a changed gift nothing about a person who was withheld since", () =>
      inTx(db, async () => {
        const w = await mission();

        const taylor = await addMissionary(db, w.A, PERSON, {
          alias: "Field partner",
        });

        await kit.saveStatement(w.admin, w.A.entity, NAMING_STATEMENT);
        const shown = await kit.shownOn(w.hosts.site, [{ missionary: w.ada }]);
        await kit.setLevel(taylor, "restricted");

        const config = outcomeOf(
          await signedInStep(
            db,
            {
              host: w.hosts.home,
              actor: w.actor,
              lines: [{ missionary: w.ada, amount: 2500 }],
            },
            "config",
            { targets: [{ missionary_id: w.ada }] },
          ),
        );

        expect(config.fund_terms).toEqual([]);
        expect(JSON.stringify(config)).not.toMatch(NAMED);

        const refusal = await refusalOf(w, [{ missionary: w.ada }], shown);
        expect(refusal).toMatchObject({
          message: "terms_changed",
          detail: "[]",
        });
      }));

    it("tells the page the new words and not whose gift it is", () =>
      inTx(db, async () => {
        const w = await withStatement();
        const targets = [{ missionary: w.ben }, { fund: w.fundOfBen }];
        const shown = await kit.shownOn(w.hosts.site, targets);
        await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
        const now = await kit.savedOn(w.hosts.site, targets);

        const { message, detail } = await refusalOf(w, targets, shown);
        expect(JSON.parse(detail)).toEqual(now);
        expect(now).toMatchObject([{ text: NEW_STATEMENT }]);
        expect(`${message} ${detail}`).not.toMatch(NAMES);

        for (const id of [w.ben, w.fundOfBen]) {
          expect(`${message} ${detail}`).not.toContain(id);
        }
      }));
  },
);
