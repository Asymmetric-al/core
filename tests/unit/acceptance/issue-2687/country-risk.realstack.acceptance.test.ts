import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  countryRiskCalls,
  countryRiskIds,
  offerErasure,
  openReviews,
  seedCountryRisk,
  seedDefaults,
  workerState,
} from "./country-risk-harness";
import { grantId, grantRow } from "./harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

import type { Caller } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const RAISED = {
  level: "restricted",
  source: "country_default",
  hidden: false,
};

const HELD = { level: "sensitive", source: "country_default", hidden: true };

const UNTOUCHED = {
  level: "standard",
  source: "unreviewed_default",
  hidden: false,
};

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: an organization's own country risk, its ratchet, and lowering with consent (Phase 10 A2, A10)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = countryRiskIds();
    const calls = countryRiskCalls(db, id);
    const { people, ask, must } = calls;
    const { admin, adminB, finance, hr, care, donor, missionary } = people;

    const refused = async (
      who: Caller,
      call: string,
      code: string,
      message = "",
    ) => {
      const result = await ask(who, call);
      expect(result.code, `${call}: ${result.message}`).toBe(code);
      expect(result.message).toContain(message);
    };

    const rows = async (sql: string, values: unknown[] = [id.TA]) =>
      readRows((await db.query(sql, values)).rows);

    const live = async () =>
      await rows(
        "select status from public.site_release_heads where tenant_id = $1",
      );

    const reviewOf = async (party: string) =>
      readText(readColumn((await openReviews(db, party))[0], "id"));

    const raiseA = async () => {
      await must(admin, calls.setCountry(id.pMA, "QM"));
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: "restricted" }]),
      );
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedCountryRisk(db, id);
    });

    beforeEach(async () => {
      await db.query("savepoint each_test");
    });

    afterEach(async () => {
      await db.query("rollback to savepoint each_test");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it("ships no country list and applies none: a list on the platform changes nobody until the organization adopts that version", async () => {
      await expect(
        rows("select 1 from private.platform_country_risk_seed", []),
      ).resolves.toEqual([]);
      await must(admin, calls.setCountry(id.pMA, "QM"));
      await seedDefaults(db, { QM: "high_risk" });

      await expect(workerState(db, id.pMA)).resolves.toEqual(UNTOUCHED);
      await expect(must(admin, "read_country_risk()")).resolves.toMatchObject({
        version: 0,
        countries: [],
        seeds: [{ seed_version: "fixture-2027", countries: 1 }],
        workers_in_unlisted_countries: 1,
        workers_without_country: 3,
      });
      await refused(admin, calls.adopt(0, "another"), "P0002");
    });

    it("raises unreviewed workers in the same transaction that adopts the policy, and withdraws their live page and approved profile", async () => {
      await must(admin, calls.setCountry(id.pMA, "QM"));
      await expect(live()).resolves.toEqual([{ status: "live" }]);

      await expect(
        must(
          admin,
          calls.setPolicy([{ country_code: "QM", level: "restricted" }]),
        ),
      ).resolves.toEqual({
        version: 1,
        workers_raised: 1,
        workers_held: 0,
        reviews: 0,
        replayed: false,
      });

      await expect(workerState(db, id.pMA)).resolves.toEqual(RAISED);
      await expect(workerState(db, id.pM2)).resolves.toEqual(UNTOUCHED);
      await expect(live()).resolves.toEqual([{ status: "withdrawn" }]);
      await expect(
        rows(
          "select review_state, safety_withdrawn from public.ministry_profile_revisions where tenant_id = $1",
        ),
      ).resolves.toEqual([
        { review_state: "withdrawn", safety_withdrawn: true },
      ]);
    });

    it("raises a worker as soon as their country is recorded, and never lowers them for a safer one", async () => {
      await must(
        admin,
        calls.setPolicy([
          { country_code: "QM", level: "restricted" },
          { country_code: "QN", level: "standard" },
        ]),
      );
      await must(admin, calls.setCountry(id.pMA, "QM"));
      await expect(workerState(db, id.pMA)).resolves.toEqual(RAISED);

      await must(admin, calls.setCountry(id.pMA, "QN"));
      await expect(workerState(db, id.pMA)).resolves.toEqual(RAISED);
      await expect(openReviews(db, id.pMA)).resolves.toMatchObject([
        { kind: "country_lowered" },
      ]);
    });

    it("hides a worker who has no usable alias, asks for one, and finishes when staff give it", async () => {
      await db.query(
        "update public.parties set public_alias = null where id = $1",
        [id.pMA],
      );
      await must(admin, calls.setCountry(id.pMA, "QM"));

      await expect(
        must(
          admin,
          calls.setPolicy([{ country_code: "QM", level: "high_risk" }]),
        ),
      ).resolves.toMatchObject({ workers_raised: 0, workers_held: 1 });
      await expect(workerState(db, id.pMA)).resolves.toEqual({
        level: "sensitive",
        source: "country_default",
        hidden: true,
      });
      await expect(live()).resolves.toEqual([{ status: "withdrawn" }]);
      await refused(
        admin,
        calls.keep(await reviewOf(id.pMA)),
        "55000",
        "alias",
      );

      await refused(
        admin,
        calls.lift(id.pMA, null, true),
        "55000",
        "agreement",
      );

      await must(admin, calls.restrict(id.pMA, "restricted", "Juniper"));
      await expect(openReviews(db, id.pMA)).resolves.toHaveLength(1);
      await must(admin, calls.restrict(id.pMA, "high_risk"));
      await expect(openReviews(db, id.pMA)).resolves.toEqual([]);
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "high_risk",
        hidden: true,
      });
    });

    const hold = async () => {
      await db.query(
        "update public.parties set public_alias = null where id = $1",
        [id.pMA],
      );
      await must(admin, calls.setCountry(id.pMA, "QM"));
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: "restricted" }]),
      );
      await expect(workerState(db, id.pMA)).resolves.toEqual(HELD);
    };

    const liftNeedsAgreement = async () => {
      await refused(
        admin,
        calls.lift(id.pMA, null, true),
        "55000",
        "agreement",
      );
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        hidden: true,
      });
    };

    const endHoldWithAgreement = async () => {
      await must(
        admin,
        calls.lower(id.pMA, "sensitive", "sensitive", { publish: true }),
      );
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        hidden: false,
      });
      await expect(
        rows(
          "select clears_do_not_publish from private.worker_lowering_consents where tenant_id = $1",
        ),
      ).resolves.toEqual([{ clears_do_not_publish: true }]);
    };

    it("keeps a country hold when staff without clearance move the worker to an unlisted country, until the worker agrees", async () => {
      await hold();
      await must(admin, calls.setRole("tenant_admin", false));
      await must(admin, calls.setCountry(id.pMA, "QN"));
      await expect(openReviews(db, id.pMA)).resolves.toMatchObject([
        { kind: "country_lowered" },
      ]);

      await liftNeedsAgreement();
      await expect(
        rows(
          "select 1 from private.worker_lowering_consents where tenant_id = $1",
        ),
      ).resolves.toEqual([]);

      await must(admin, calls.setRole("tenant_admin", true));
      await endHoldWithAgreement();
    });

    it.each([
      ["cleared", null],
      ["lowered", "standard"],
      ["lowered to the worker's own level", "sensitive"],
    ])(
      "keeps a country hold when the country's level is %s, also once the review is kept, until the worker agrees",
      async (_, level) => {
        await hold();
        await must(admin, calls.setPolicy([{ country_code: "QM", level }], 1));
        await liftNeedsAgreement();

        await must(admin, calls.keep(await reviewOf(id.pMA)));
        await expect(openReviews(db, id.pMA)).resolves.toEqual([]);
        await liftNeedsAgreement();

        await endHoldWithAgreement();
      },
    );

    it("keeps a country hold that asked for High risk when a safer country asks for less, until the worker reaches High risk", async () => {
      await hold();
      await must(
        admin,
        calls.setPolicy(
          [
            { country_code: "QM", level: "high_risk" },
            { country_code: "QN", level: "restricted" },
          ],
          1,
        ),
      );
      await must(admin, calls.setCountry(id.pMA, "QN"));
      await must(admin, calls.restrict(id.pMA, "restricted", "Juniper"));
      await liftNeedsAgreement();

      await must(admin, calls.restrict(id.pMA, "high_risk"));
      await must(admin, calls.lift(id.pMA, null, true));
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "high_risk",
        hidden: false,
      });
    });

    it("does not end a country hold for an alias alone, or for an agreement that leaves the worker hidden", async () => {
      await hold();
      await must(admin, calls.setCountry(id.pMA, "QN"));
      await must(admin, calls.restrict(id.pMA, "sensitive", "Juniper"));
      await liftNeedsAgreement();
      await must(admin, calls.lower(id.pMA, "sensitive", "standard"));
      await liftNeedsAgreement();
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "standard",
        hidden: true,
      });
    });

    it("asks for no agreement to end a do not publish that the country policy did not set", async () => {
      await raiseA();
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: null }], 1),
      );
      await expect(openReviews(db, id.pMA)).resolves.toMatchObject([
        { kind: "country_lowered" },
      ]);

      for (const party of [id.pMA, id.pM2]) {
        await must(admin, calls.hide(party));
        await expect(workerState(db, party)).resolves.toMatchObject({
          hidden: true,
        });
        await must(admin, calls.lift(party, null, true));
        await expect(workerState(db, party)).resolves.toMatchObject({
          hidden: false,
        });
      }
    });

    it("asks for no agreement to end a later do not publish once a country hold has ended", async () => {
      await hold();
      await endHoldWithAgreement();
      await must(admin, calls.hide(id.pMA));
      await must(admin, calls.lift(id.pMA, null, true));
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        hidden: false,
      });
    });

    it("tells staff who may restrict publication, without clearance, whether a country hold is in force, and nobody else", async () => {
      const held = (party: string) => `worker_has_country_hold('${party}')`;
      await hold();
      await must(admin, calls.setRole("tenant_admin", false));
      await must(admin, calls.setCountry(id.pMA, "QN"));

      await expect(must(admin, held(id.pMA))).resolves.toBe(true);
      await must(admin, calls.hide(id.pM2));
      await expect(must(admin, held(id.pM2))).resolves.toBe(false);

      for (const who of [finance, hr, care, donor, missionary]) {
        await refused(who, held(id.pMA), "42501");
      }

      await refused(adminB, held(id.pMA), "P0002");
      await must(admin, calls.setRole("tenant_admin", true));
      await endHoldWithAgreement();
      await expect(must(admin, held(id.pMA))).resolves.toBe(false);
    });

    it("keeps what a person decided: a safer level stays, and a less safe one stays but asks for a look", async () => {
      await must(admin, calls.setCountry(id.pV, "QM"));
      await must(admin, calls.restrict(id.pMA, "sensitive"));
      await must(admin, calls.setCountry(id.pMA, "QM"));

      await expect(
        must(
          admin,
          calls.setPolicy([{ country_code: "QM", level: "restricted" }]),
        ),
      ).resolves.toMatchObject({ workers_raised: 0, reviews: 1 });

      await expect(workerState(db, id.pV)).resolves.toMatchObject({
        level: "high_risk",
        source: "manual",
      });
      await expect(openReviews(db, id.pV)).resolves.toEqual([]);
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "sensitive",
        source: "manual",
      });
      await expect(openReviews(db, id.pMA)).resolves.toMatchObject([
        { kind: "manual_below_country" },
      ]);

      await must(admin, calls.keep(await reviewOf(id.pMA)));
      await expect(openReviews(db, id.pMA)).resolves.toEqual([]);
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "sensitive",
      });
    });

    it("lowers nobody when a country is lowered or its entry is cleared; each worker waits for a decision", async () => {
      await raiseA();

      await expect(
        must(admin, calls.setPolicy([{ country_code: "QM", level: null }], 1)),
      ).resolves.toMatchObject({ version: 2, reviews: 1 });
      await expect(workerState(db, id.pMA)).resolves.toEqual(RAISED);

      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: "high_risk" }], 2),
      );
      await expect(openReviews(db, id.pMA)).resolves.toEqual([]);
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "high_risk",
        source: "country_default",
      });
    });

    it("keeps the organization's own entry over an adopted list, and follows the list once the entry is cleared", async () => {
      await seedDefaults(db, { QM: "restricted", QN: "sensitive" });
      await must(admin, calls.setCountry(id.pMA, "QM"));
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: "standard" }]),
      );
      await must(admin, calls.adopt(1));

      await expect(workerState(db, id.pMA)).resolves.toEqual(UNTOUCHED);
      await expect(must(admin, "read_country_risk()")).resolves.toMatchObject({
        version: 2,
        countries: [
          {
            country_code: "QM",
            level: "standard",
            own_level: "standard",
            adopted_level: "restricted",
          },
          { country_code: "QN", level: "sensitive", own_level: null },
        ],
      });

      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: null }], 2),
      );
      await expect(workerState(db, id.pMA)).resolves.toEqual(RAISED);
    });

    it("never changes a version or a platform list after it was written", async () => {
      await seedDefaults(db, { QM: "restricted" });
      await must(admin, calls.adopt());

      for (const sql of [
        "update private.platform_country_risk_seed set default_security_level = 'standard'",
        "delete from private.platform_country_risk_seed",
        "truncate private.platform_country_risk_seed",
        "update private.country_risk set default_security_level = 'standard'",
        "delete from private.country_risk",
      ]) {
        await db.query("savepoint change");
        await expect(db.query(sql), sql).rejects.toMatchObject({
          code: "23514",
        });
        await db.query("rollback to savepoint change");
      }
    });

    it("answers the same request once, refuses a reused id and a policy that moved on", async () => {
      const request = randomUUID();
      const change = [{ country_code: "QM", level: "restricted" }];
      await must(admin, calls.setPolicy(change, 0, request));
      await expect(
        must(admin, calls.setPolicy(change, 0, request)),
      ).resolves.toMatchObject({ version: 1, replayed: true });

      await refused(
        admin,
        calls.setPolicy(change, 0, request, "Something else"),
        "55000",
        "request id",
      );
      await refused(admin, calls.setPolicy(change), "55000", "changed");
    });

    it.each([
      ["no entry", "[]"],
      ["an unknown level", '[{"country_code":"QM","level":"secret"}]'],
      ["a country by name", '[{"country_code":"Qumar","level":"restricted"}]'],
      ["a missing level", '[{"country_code":"QM"}]'],
      ["an extra field", '[{"country_code":"QM","level":null,"x":1}]'],
      [
        "the same country twice",
        '[{"country_code":"QM","level":"restricted"},{"country_code":"QM","level":"standard"}]',
      ],
      ["something that is not a list", "{}"],
    ])("refuses a policy with %s", async (_, changes) => {
      await refused(
        admin,
        `set_country_risk('${changes}'::jsonb, 'Ours', 0, '${randomUUID()}', 'Yearly review')`,
        "22023",
      );
      await expect(
        rows(
          "select 1 from private.country_risk_versions where tenant_id = $1",
        ),
      ).resolves.toEqual([]);
    });

    it("lowers only with Security Clearance, a fresh proof and the worker's recorded agreement", async () => {
      await raiseA();
      await must(admin, calls.restrict(id.pMA, "high_risk"));

      for (const call of [
        calls.lift(id.pMA, "standard"),
        calls.lift(id.pMA, "restricted"),
      ]) {
        await refused(admin, call, "55000", "agreement");
      }

      for (const options of [
        { consentedOn: null },
        { consentedOn: "2999-01-01" },
        { evidence: null },
        { evidence: " \u200B " },
      ]) {
        await refused(
          admin,
          calls.lower(id.pMA, "high_risk", "standard", options),
          "22023",
        );
      }

      await refused(
        admin,
        calls.lower(id.pMA, "restricted", "standard"),
        "55000",
        "changed",
      );
      await refused(
        admin,
        calls.lower(id.pMA, "high_risk", "high_risk"),
        "22023",
      );

      await must(admin, calls.setRole("tenant_admin", false));
      await refused(
        admin,
        calls.lower(id.pMA, "high_risk", "standard"),
        "42501",
      );
      await must(admin, calls.setRole("tenant_admin", true));

      await expect(
        must(admin, calls.lower(id.pMA, "high_risk", "standard")),
      ).resolves.toMatchObject({ security_level: "standard" });
      await expect(workerState(db, id.pMA)).resolves.toEqual({
        level: "standard",
        source: "manual",
        hidden: false,
      });
      await expect(
        rows(
          "select party_id, from_level, to_level, evidence, recorded_by from private.worker_lowering_consents where tenant_id = $1",
        ),
      ).resolves.toEqual([
        {
          party_id: id.pMA,
          from_level: "high_risk",
          to_level: "standard",
          evidence: "Signed letter in the personnel file",
          recorded_by: id.US,
        },
      ]);

      await expect(live()).resolves.toEqual([{ status: "withdrawn" }]);
      await refused(admin, calls.lift(id.pV, "standard"), "55000", "agreement");
    });

    it("uses one agreement for one lowering, also in the same transaction", async () => {
      await raiseA();
      await must(admin, calls.lower(id.pMA, "restricted", "standard"));
      await must(admin, calls.restrict(id.pMA, "restricted"));
      await refused(
        admin,
        calls.lift(id.pMA, "standard"),
        "55000",
        "agreement",
      );
      await expect(workerState(db, id.pMA)).resolves.toMatchObject({
        level: "restricted",
      });
    });

    it("ends open identity requests when a worker is lowered", async () => {
      await raiseA();
      const grant = grantId(await must(finance, calls.request(id.pMA)));
      await must(admin, calls.lower(id.pMA, "restricted", "standard"));
      await expect(grantRow(db, grant)).resolves.toMatchObject({
        state: "revoked",
        end_cause: "level_lowered",
      });
    });

    it("gives emergency and requested access no say over countries, policy or levels", async () => {
      await raiseA();
      await must(admin, calls.setRole("tenant_admin", false));
      await must(admin, calls.emergency(id.pMA));

      for (const call of [
        calls.lower(id.pMA, "restricted", "standard"),
        calls.setPolicy([{ country_code: "QM", level: "standard" }], 1),
        calls.adopt(1),
        "read_country_risk()",
        `read_worker_country('${id.pMA}', 'Visa paperwork')`,
        calls.keep(randomUUID()),
      ]) {
        await refused(admin, call, "42501");
      }

      const reveal = await calls.reveal(admin, id.pMA);
      expect(reveal.code).toBe("P0002");
    });

    it("refuses everybody else and the other organization", async () => {
      await raiseA();
      await must(admin, calls.setRole("staff:hr", true));

      for (const who of [finance, care, donor, missionary]) {
        for (const call of [
          "read_country_risk()",
          calls.setPolicy([{ country_code: "QM", level: "standard" }], 1),
          calls.setCountry(id.pMA, "QN"),
          calls.lower(id.pMA, "restricted", "standard"),
        ]) {
          await refused(who, call, "42501");
        }
      }

      await must(hr, "read_country_risk()");
      await refused(hr, calls.lower(id.pMA, "restricted", "standard"), "42501");

      await expect(must(adminB, "read_country_risk()")).resolves.toMatchObject({
        version: 0,
        countries: [],
      });

      for (const call of [
        calls.setCountry(id.pMA, "QN"),
        calls.lower(id.pMA, "restricted", "standard"),
        `read_worker_country('${id.pMA}', 'Visa paperwork')`,
      ]) {
        await refused(adminB, call, "P0002");
      }

      for (const table of [
        "private.country_risk",
        "private.worker_countries",
        "private.country_risk_reviews",
        "private.worker_lowering_consents",
        "private.platform_country_risk_seed",
      ]) {
        const direct = await calls.keepAs(
          "authenticated",
          admin,
          `select * from ${table}`,
        );

        expect(direct.code, table).toBe("42501");
      }
    });

    it("records each look at a worker's country and writes the country to no ordinary record", async () => {
      await raiseA();
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: null }], 1),
      );

      await expect(
        must(admin, `read_worker_country('${id.pMA}', 'Visa paperwork')`),
      ).resolves.toEqual({ party_id: id.pMA, country_code: "QM" });
      await expect(
        rows(
          "select record_ref, access_basis, origin from private.sensitive_read_audit where tenant_id = $1",
        ),
      ).resolves.toEqual([
        {
          record_ref: id.pMA,
          access_basis: "clearance",
          origin: "read_worker_country",
        },
      ]);

      const ordinary = await rows(
        "select action, details::text as details from public.audit_logs where tenant_id = $1",
      );

      expect(ordinary.map((row) => row.action)).toEqual(
        expect.arrayContaining([
          "worker_country_set",
          "country_risk_adopted",
          "worker_publication_restricted",
        ]),
      );
      expect(JSON.stringify(ordinary)).not.toContain("QM");

      const reviews = readRow(
        readColumn(await must(admin, "read_country_risk()"), "reviews"),
      );

      expect(reviews.open).toHaveLength(1);
      expect(JSON.stringify(reviews)).not.toContain("QM");
    });

    it("creates a worker already protected by their country, or not at all without an alias", async () => {
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: "restricted" }]),
      );

      const create = (
        alias: string,
        level = "null",
        country = "QM",
        pseudonym = "false",
      ) =>
        `create_worker_in_country('Worker Larch', 'Legal Larch', '${country}', null, null, ${level}, ${alias}, null, 'New worker', ${pseudonym})`;

      await refused(admin, create("null"), "23514", "alias");
      await expect(
        rows(
          "select 1 from public.parties where tenant_id = $1 and display_name = 'Worker Larch'",
        ),
      ).resolves.toEqual([]);

      const created = await must(admin, create("'Rowan'"));
      await expect(
        workerState(db, readText(readColumn(created, "party_id"))),
      ).resolves.toEqual(RAISED);

      const open = await must(admin, create("'Aspen'", "'standard'"));
      await expect(
        workerState(db, readText(readColumn(open, "party_id"))),
      ).resolves.toEqual(RAISED);

      const safer = await must(admin, create("'Cedar'", "'high_risk'"));
      await expect(
        workerState(db, readText(readColumn(safer, "party_id"))),
      ).resolves.toMatchObject({ level: "high_risk", source: "manual" });

      const unlisted = await must(admin, create("null", "null", "QN"));
      await expect(
        workerState(db, readText(readColumn(unlisted, "party_id"))),
      ).resolves.toEqual(UNTOUCHED);
    });

    it("forgets an erased worker's country and the words about them, and keeps none afterwards", async () => {
      await raiseA();
      await must(admin, calls.lower(id.pMA, "restricted", "sensitive"));
      await must(
        admin,
        calls.setPolicy([{ country_code: "QM", level: "high_risk" }], 1),
      );
      await offerErasure(db);
      await must(
        admin,
        `erase_person('${id.TA}', '${id.pMA}', '${randomUUID()}', 'Asked for it')`,
      );

      await expect(
        rows("select 1 from private.worker_countries where tenant_id = $1"),
      ).resolves.toEqual([]);
      await expect(openReviews(db, id.pMA)).resolves.toEqual([]);
      await expect(
        rows(
          "select evidence, reason from private.worker_lowering_consents where tenant_id = $1",
        ),
      ).resolves.toEqual([{ evidence: "Erased", reason: "Erased" }]);
      await refused(admin, calls.setCountry(id.pMA, "QM"), "P0002");
    });
  },
);
