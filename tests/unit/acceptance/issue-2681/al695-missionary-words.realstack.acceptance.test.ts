import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { createGivingConfigHandler } from "../../../../packages/api/src/donate/guest/config-handler";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import { transactionBody } from "../shared/migration-sql";
import {
  MIGRATION,
  NAMED,
  NAMING_STATEMENT,
  NEW_STATEMENT,
  PERSON,
  REASON,
  SAVE_SQL,
  STATEMENT,
  donorTermsOf,
  missionaryWordsKit,
  statementTerms,
} from "./al695-missionary-words-harness";
import type {
  MissionaryWordsWorld,
  Target,
} from "./al695-missionary-words-harness";
import { pageSends, termsContact } from "./page-sends";
import type { Shown } from "./page-sends";
import { readRow, readText } from "./postgres-result";
import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  beginArgs,
  blockedBy,
  configRead,
  endClean,
  guestContact,
  inTx,
  outcomeOf,
  pay,
  pidOf,
  requiredFixture,
  role,
  secondEntityBinding,
  signedInStep,
  staff,
  twoSessions,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { earlierShownTerms } from "../../packages/api/donate/release-before-missionary-words";

const NAMES = /Rest1 worker|Field partner/;

const NOT_CAPTURED = { state: "not_captured" };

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

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words an organization gives everyone who gives toward a missionary (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = missionaryWordsKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const mission = async () => {
      const w = await kit.world();
      const ada = await worker(db, w.A, "standard", "Ada in the field");
      const ben = await worker(db, w.A, "restricted");

      return {
        ...w,
        ada,
        ben,
        fundOfBen: await kit.fundOf(w.A, {
          name: "Rest1 worker family fund",
          note: "Support Rest1 worker",
          missionary: ben,
        }),
        water: await kit.fundOf(w.A),
      };
    };

    const withStatement = async () => {
      const w = await mission();
      await kit.saveStatement(w.admin, w.A.entity, STATEMENT);

      return w;
    };

    type Mission = MissionaryWordsWorld & {
      ada: string;
      ben: string;
      fundOfBen: string;
      water: string;
    };

    const digestOn = async (host: string, target: Target) => {
      const [terms] = await kit.shownOn(host, [target]);

      return requiredFixture(terms).digest;
    };

    const nowOrdinary = (fund: string, note: string | null) =>
      kit.inReplica(
        "update public.funds set missionary_id=null, fund_kind='organization', public_note=$2 where id=$1",
        [fund, note],
      );

    const nowMissionarys = (fund: string, missionary: string) =>
      kit.inReplica(
        "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
        [fund, missionary],
      );

    const giving = (targets: Target[]) =>
      targets.map((target) => ({ ...target, cents: 2500 }));

    const guestTerms = async (
      host: unknown,
      targets: unknown,
      source: unknown,
    ) => {
      await role(db, "service_role");

      const result = await db.query(
        "select public.checkout_shown_terms($1,$2::jsonb,$3) as answer",
        [host, JSON.stringify(targets), source],
      );

      await role(db, null);

      return readRow(result.rows[0]).answer;
    };

    const guestConfig = async (
      w: Mission,
      afterAdmission: () => Promise<void>,
    ) => {
      const host = w.hosts.site;

      const handler = createGivingConfigHandler({
        enabled: () => true,
        publishableKey: () => "pk_test_695",
        rpc: () => async (name, args) => {
          if (name === "checkout_giving_config") {
            const data = await configRead(db, host, [{ fund: w.water }]);
            await afterAdmission();

            return { data, error: null };
          }

          if (name !== "checkout_shown_terms") {
            return { data: null, error: null };
          }

          return {
            data: await guestTerms(
              args.p_host,
              args.p_targets,
              args.p_source_site,
            ),
            error: null,
          };
        },
      });

      return await handler(
        new Request(`https://${host}/api/checkout/config`, {
          method: "POST",
          headers: { host },
          body: JSON.stringify({ targets: [{ fundId: w.water }] }),
        }),
      );
    };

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

    const refusalOf = async (
      w: Mission,
      targets: Target[],
      shown: readonly Shown[],
    ) => {
      await role(db, "service_role");
      await db.query("savepoint refused");

      const refusal = await db
        .query(
          BEGIN_SQL,
          beginArgs({
            host: w.hosts.site,
            lines: targets.map((target) => ({ ...target, amount: 2500 })),
            contact: { ...w.contact, ...termsContact(shown) },
          }),
        )
        .then(() => null)
        .catch((error: unknown) =>
          z
            .looseObject({ message: z.string(), detail: z.string() })
            .parse(error),
        );

      await db.query("rollback to savepoint refused");

      return requiredFixture(refusal);
    };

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

    const paidAndPosted = async (
      w: Mission,
      target: Target,
      between?: (donation: string) => Promise<void>,
    ) => {
      const shown = await kit.shownOn(w.hosts.site, [target]);

      const { id } = await kit.given(kit.ways[0], w, {
        lines: [{ ...target, cents: 2500 }],
        shown,
      });

      await pay(db, {
        side: w.A,
        donationId: uuidText.parse(id),
        amount: 2500,
        lines: [{ ...target, amount: 2500 }],
        contact: null,
      });
      await between?.(id);
      const posted = await kit.post(w.A, w.admin, id);

      const [value] = await kit.saved(
        "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1",
        posted,
      );

      return {
        donation: id,
        posted,
        digest: requiredFixture(shown[0]).digest,
        terms: donorTermsOf(value),
      };
    };

    it("carries the words to the posted line of a missionary and of a Fund for one, also after a change", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gifts = [
          await paidAndPosted(w, { missionary: w.ada }),
          await paidAndPosted(w, { fund: w.fundOfBen }),
          await paidAndPosted(w, { missionary: w.ben }, async () => {
            await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
          }),
        ];

        const [first] = gifts;

        for (const { donation, digest, terms } of gifts) {
          expect(digest).toBe(requiredFixture(first).digest);
          expect({ ...terms, evidence: null }).toEqual({
            ...statementTerms(w.A.entity, digest),
            evidence: null,
          });
          expect(terms).toMatchObject({
            evidence: { reference: { donation_id: donation } },
          });
          expect(JSON.stringify(terms)).not.toMatch(NAMES);
        }
      }));

    it("keeps the words and names nobody when the missionary was restricted between the gift and its posting", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gift = await paidAndPosted(w, { missionary: w.ada }, () =>
          kit.inReplica(
            `update public.parties set security_level='restricted'
              where id=(select party_id from public.missionaries where id=$1)`,
            [w.ada],
          ),
        );

        expect(gift.terms).toMatchObject(
          statementTerms(w.A.entity, gift.digest),
        );
        expect(JSON.stringify(gift.terms)).not.toMatch(NAMES);
      }));

    it("still takes a Fund's own words from the line when the Fund became a missionary's", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gift = await paidAndPosted(w, { fund: w.water }, () =>
          kit.inReplica(
            "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
            [w.water, w.ben],
          ),
        );

        expect(gift.terms).toMatchObject({
          state: "captured",
          text: null,
          digest: gift.digest,
        });
      }));

    it("doesn't claim the words for a line that staff moved to another Fund", () =>
      inTx(db, async () => {
        const w = await withStatement();

        const gift = await paidAndPosted(w, { missionary: w.ada }, (id) =>
          kit.moveTo(w.admin, id, w.water),
        );

        expect(gift.terms).toMatchObject(NOT_CAPTURED);
        expect(gift.terms).not.toHaveProperty("text");
        const [intake] = await kit.donationTerms(gift.donation);
        expect(donorTermsOf(intake)).toMatchObject(
          statementTerms(w.A.entity, gift.digest),
        );
      }));

    it("posts one signed-in gift to the missionary's Fund and a separate fee after a retry with new words", () =>
      inTx(db, async () => {
        const w = await withStatement();
        const target = { fund: w.fundOfBen };
        const lines = [{ ...target, cents: 10_000 }];

        const options = {
          key: randomUUID(),
          giver: w.giver,
          anonymous: true,
          coverFees: true,
          cardRateBps: 290,
          fundTerms: await kit.shownOn(w.hosts.site, [target]),
        };

        const gift = await kit.signUp(w.A, lines, options);
        const before = await kit.everythingSaved(w.A.tenant);
        await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);

        const retry = await kit.enter(w.A, lines, {
          ...options,
          fundTerms: await kit.shownOn(w.hosts.site, [target]),
        });

        expect(outcomeOf(retry.result)).toMatchObject({
          outcome: "replayed",
          group_id: gift.group,
        });
        await expect(kit.everythingSaved(w.A.tenant)).resolves.toEqual(before);

        const donation = await kit.paid(gift);
        const posted = await kit.post(w.A, w.admin, donation);

        const allocations = await kit.rows(
          `select g.id, g.is_anonymous, l.amount::int as cents, l.is_fee_cover as fee,
                  f.is_reserved_fee_cover as reserved, f.id=$3 as chosen
             from public.posted_gifts g
             join public.posted_gift_lines l on l.posted_gift_id=g.id
             join public.funds f on f.id=l.fund_id
             join public.donors d on d.id=g.donor_id
             join public.account_links a on (a.tenant_id,a.party_id)=(d.tenant_id,d.party_id)
            where g.donation_id=$1 and a.user_id=$2 order by l.line_number`,
          [donation, w.giver.user, target.fund],
        );

        const own = { id: posted, is_anonymous: true };
        expect(allocations).toEqual([
          { ...own, cents: 10_000, fee: false, reserved: false, chosen: true },
          { ...own, cents: 330, fee: true, reserved: true, chosen: false },
        ]);
        await expect(kit.entries(posted)).resolves.toEqual([]);
        const digest = requiredFixture(options.fundTerms[0]).digest;
        await expect(kit.signupOnPosted(posted)).resolves.toMatchObject([
          { donor_terms: statementTerms(w.A.entity, digest) },
          { donor_terms: { state: "not_applicable" } },
        ]);
      }));

    it("names the sign-up words on each monthly payment, and a change of amount keeps them after a change", () =>
      inTx(db, async () => {
        const w = await withStatement();

        for (const target of [{ missionary: w.ben }, { fund: w.fundOfBen }]) {
          await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
          const { version } = await kit.savedStatement(w.admin, w.A.entity);
          const shown = await kit.shownOn(w.hosts.site, [target]);

          const gift = await kit.signUp(w.A, [{ ...target, cents: 2500 }], {
            fundTerms: shown,
          });

          const donation = await kit.paid(gift);
          await kit.saveStatement(w.admin, w.A.entity, NEW_STATEMENT);
          const effective = await kit.changeAmount(gift, 0, 4000);

          const words = statementTerms(
            w.A.entity,
            requiredFixture(shown[0]).digest,
            { version },
          );

          const [first, second] = (await kit.terms(gift.group)).map(
            donorTermsOf,
          );

          expect(first).toMatchObject(words);
          expect(second).toEqual(first);

          const later = await kit.paid(gift, { start: effective + 86_400 });

          for (const id of [donation, later]) {
            await expect(kit.signupOnIntake(id)).resolves.toMatchObject([
              { state: "found", donor_terms: words },
            ]);

            const posted = await kit.signupOnPosted(
              await kit.post(w.A, w.admin, id),
            );

            expect(posted).toMatchObject([
              { state: "found", donor_terms: words },
            ]);
            expect(JSON.stringify(posted)).not.toMatch(/Rest1 worker/);
          }
        }
      }));

    it.each([
      ["one-time", 0],
      ["monthly", 2],
    ] as const)(
      "waits for a statement that is being saved, and takes no %s gift with the old words after it",
      (_, place) =>
        twoSessions(db, ADMIN_URL ?? "", async (s1, s2, fx, hosts) => {
          const who = await staff(db, fx.A, "admin");
          const ada = await worker(db, fx.A, "standard");
          const giver = await kit.newGiver(fx.A);

          const save = (text: string, version: number) =>
            asCaller(s1, who, SAVE_SQL, [
              fx.A.tenant,
              fx.A.entity,
              text,
              version,
              REASON,
            ]);

          await s1.query("begin");
          outcomeOf(await save(STATEMENT, 0));
          await s1.query("commit");

          const shown = await inTx(db, () =>
            kit.shownOn(hosts.site, [{ missionary: ada }]),
          );

          await s1.query("begin");
          await s2.query("begin");
          outcomeOf(await save(NEW_STATEMENT, 1));
          const pid = await pidOf(s2);

          const gift = missionaryWordsKit(s2).ways[place].give(
            { A: fx.A, hosts, contact: guestContact(), giver },
            { lines: [{ missionary: ada, cents: 2500 }], shown },
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query("commit");
          await expect(gift).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "terms_changed",
          });
          await s2.query("rollback");
        }),
    );

    const INTAKES = [
      {
        kind: "one-time",
        place: 0,
        table: "public.donations",
        queued:
          "select count(*)::int as queued from public.donation_saga_outbox where donation_id=$1",
      },
      {
        kind: "monthly",
        place: 2,
        table: "public.recurring_groups",
        queued:
          "select count(*)::int as queued from public.recurring_provider_ops where group_id=$1",
      },
    ] as const;

    async function betweenCheckAndLines(
      { place, table, queued }: (typeof INTAKES)[number],
      meanwhile: (
        s1: Client,
        w: { side: Side; admin: Staff; taylor: string },
      ) => Promise<() => Promise<void>>,
    ) {
      return await twoSessions(
        db,
        ADMIN_URL ?? "",
        async (s1, s2, fx, hosts) => {
          const admin = await staff(db, fx.A, "admin");
          const ada = await worker(db, fx.A, "standard");

          const taylor = await addMissionary(db, fx.A, PERSON, {
            alias: "Field partner",
          });

          const giver = await kit.newGiver(fx.A);
          await s1.query("begin");
          outcomeOf(
            await asCaller(s1, admin, SAVE_SQL, [
              fx.A.tenant,
              fx.A.entity,
              NAMING_STATEMENT,
              0,
              REASON,
            ]),
          );
          await s1.query("commit");

          const shown = await inTx(db, () =>
            kit.shownOn(hosts.site, [{ missionary: ada }]),
          );

          await s1.query("begin");
          await s1.query(`lock table ${table} in share mode`);
          await s2.query("begin");
          const intakePid = await pidOf(s2);
          const own = missionaryWordsKit(s2);
          const way = own.ways[place];

          const gift = way.give(
            { A: fx.A, hosts, contact: guestContact(), giver },
            { lines: [{ missionary: ada, cents: 2500 }], shown },
          );

          await expect(blockedBy(db, intakePid)).resolves.toBe(true);

          const afterwards = await meanwhile(s1, {
            side: fx.A,
            admin,
            taylor,
          });

          await s1.query("commit");
          const command = outcomeOf(await gift);
          const id = readText(command[way.id]);
          await role(s2, null);
          const terms = (await way.terms(id)).map(donorTermsOf);
          const { rows } = await s2.query(queued, [id]);
          await s2.query("rollback");
          await afterwards();

          return { outcome: command.outcome, terms, rows };
        },
      );
    }

    const KEPT_AS_CONFIRMED = {
      outcome: "created",
      terms: [{ state: "captured", text: NAMING_STATEMENT }],
      rows: [{ queued: 1 }],
    };

    it.each(INTAKES)(
      "writes the words that a $kind gift was checked with, also when the person they name is withheld before the lines are written",
      async (intake) => {
        await expect(
          betweenCheckAndLines(intake, async (s1, { taylor }) => {
            await s1.query(
              "update public.parties set security_level='restricted' where id=(select party_id from public.missionaries where id=$1)",
              [taylor],
            );

            return () => Promise.resolve();
          }),
        ).resolves.toMatchObject(KEPT_AS_CONFIRMED);
      },
    );

    it.each(INTAKES)(
      "writes the words that a $kind gift was checked with, and lets staff save others only after it",
      async (intake) => {
        const s3 = new Client({ connectionString: ADMIN_URL });
        await s3.connect();

        try {
          await expect(
            betweenCheckAndLines(intake, async (_s1, { side, admin }) => {
              await s3.query("begin");
              const saver = await pidOf(s3);

              const saving = asCaller(s3, admin, SAVE_SQL, [
                side.tenant,
                side.entity,
                NEW_STATEMENT,
                1,
                REASON,
              ]);

              await expect(blockedBy(db, saver)).resolves.toBe(true);

              return async () => {
                outcomeOf(await saving);
                await s3.query("rollback");
              };
            }),
          ).resolves.toMatchObject(KEPT_AS_CONFIRMED);
        } finally {
          await s3.end();
        }
      },
    );

    const functions = () =>
      kit.rows(
        `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname in ('private','tenant_guard','public') and p.prokind='f' order by 1`,
      );

    const comments = () =>
      kit.rows(
        `select a.attrelid::regclass::text as name, col_description(a.attrelid,a.attnum) as about
           from pg_attribute a
          where a.attname='purpose_snapshot' and a.attnum>0
            and col_description(a.attrelid,a.attnum) is not null order by 1`,
      );

    const apply = async (file: string) => {
      await role(db, null);
      await db.query("set constraints all immediate");
      const answer = await attempt(db, transactionBody(file));
      await role(db, null);
      await db.query("set constraints all deferred");

      return answer;
    };

    it("goes back to the commands of before while no statement was ever saved, and forward again", () =>
      inTx(db, async () => {
        const w = await mission();

        const lines = [
          { missionary: w.ada, cents: 2500 },
          { fund: w.water, cents: 2500 },
        ];

        const after = await functions();
        const saidAfter = await comments();
        await expect(apply(`rollback_${MIGRATION}`)).resolves.toMatchObject({
          ok: true,
        });

        const before = new Map(
          (await functions()).map((row) => [row.name, row.body]),
        );

        const names = (rows: typeof after) =>
          rows.map((row) => readText(row.name).split("(")[0]);

        expect(names(after.filter((row) => !before.has(row.name)))).toEqual([
          "private.checkout_line_terms",
          "private.names_withheld_worker",
          "private.shown_line_digest",
          "private.texts_naming_withheld_worker",
          "set_missionary_gift_statement",
          "tenant_guard.set_missionary_gift_statement",
        ]);
        expect(
          names(
            after.filter(
              (row) =>
                before.has(row.name) && before.get(row.name) !== row.body,
            ),
          ),
        ).toEqual([
          "checkout_shown_terms",
          "private.checkout_terms_for",
          "private.donor_terms_at_posting",
          "private.shown_terms_changed",
          "private.with_shown_terms",
          "tenant_guard.begin_line_gift",
          "tenant_guard.begin_recurring_gift",
          "tenant_guard.list_payment_legal_entities",
          "tenant_guard.read_accounting_donor_terms",
        ]);
        await expect(comments()).resolves.not.toEqual(saidAfter);

        for (const way of kit.ways) {
          const shown = await kit.shownOn(w.hosts.site, [{ fund: w.water }]);
          await expect(
            kit.given(way, w, { lines, shown }),
            way.way,
          ).resolves.toMatchObject({
            terms: [NOT_CAPTURED, { state: "captured" }],
          });
        }

        await expect(apply(MIGRATION)).resolves.toMatchObject({ ok: true });
        await expect(functions()).resolves.toEqual(after);
        await expect(comments()).resolves.toEqual(saidAfter);
        await kit.saveStatement(w.admin, w.A.entity, STATEMENT);
        await expect(
          kit.savedOn(w.hosts.site, [{ missionary: w.ada }]),
        ).resolves.toMatchObject([{ text: STATEMENT }]);
      }));

    it("doesn't go back once a statement was saved, also when it was cleared since, and a gift keeps its words", () =>
      inTx(db, async () => {
        const w = await withStatement();
        const gift = await paidAndPosted(w, { missionary: w.ada });
        await kit.saveStatement(w.admin, w.A.entity, "");
        const before = await functions();

        const advice: unknown = expect.stringContaining(
          "repair forward instead",
        );

        await expect(apply(`rollback_${MIGRATION}`)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: advice,
        });
        await expect(functions()).resolves.toEqual(before);

        const [posted] = await kit.saved(
          "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1",
          gift.posted,
        );

        expect(donorTermsOf(posted)).toMatchObject(
          statementTerms(w.A.entity, gift.digest),
        );
        await expect(
          kit.rows(
            "select statement from private.missionary_gift_statements where tenant_id=$1 and legal_entity_id=$2 and version=1",
            [w.A.tenant, w.A.entity],
          ),
        ).resolves.toEqual([{ statement: STATEMENT }]);
      }));

    it("keeps the statements and the building blocks closed to every role that sends requests", () =>
      inTx(db, async () => {
        await expect(
          kit.rows(
            `select n.nspname||'.'||p.proname as name, r.rolname::text as role
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join pg_roles r
              where p.proname in ('checkout_line_terms','checkout_terms_for','checkout_shown_terms','shown_terms_changed',
                                  'names_withheld_worker','shown_line_digest','texts_naming_withheld_worker',
                                  'with_shown_terms','donor_terms_at_posting','set_missionary_gift_statement')
                and r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_function_privilege(r.oid,p.oid,'EXECUTE')
              order by n.nspname, p.proname, r.rolname`,
          ),
        ).resolves.toEqual([
          { name: "private.checkout_terms_for", role: "tenant_guard" },
          { name: "private.names_withheld_worker", role: "tenant_guard" },
          { name: "private.shown_line_digest", role: "tenant_guard" },
          { name: "private.shown_terms_changed", role: "tenant_guard" },
          {
            name: "private.texts_naming_withheld_worker",
            role: "tenant_guard",
          },
          {
            name: "public.checkout_shown_terms",
            role: "service_role",
          },
          {
            name: "public.set_missionary_gift_statement",
            role: "authenticated",
          },
          {
            name: "tenant_guard.set_missionary_gift_statement",
            role: "authenticated",
          },
          {
            name: "tenant_guard.set_missionary_gift_statement",
            role: "tenant_guard",
          },
        ]);
        await expect(
          kit.rows(
            `select r.rolname::text as role, privilege
               from pg_roles r cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) as privilege
              where r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_table_privilege(r.oid,'private.missionary_gift_statements',privilege)
              order by 1, 2`,
          ),
        ).resolves.toEqual([
          { role: "tenant_guard", privilege: "INSERT" },
          { role: "tenant_guard", privilege: "SELECT" },
        ]);
      }));
  },
);
