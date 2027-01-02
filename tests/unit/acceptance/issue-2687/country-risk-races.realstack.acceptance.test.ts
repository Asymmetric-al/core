import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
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
  workerState,
} from "./country-risk-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOn,
} from "../issue-2678/harness";
import { copyOfDatabase } from "../shared/database-copy";
import { readColumn, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: country risk under simultaneous commands (committed, on a copy of the database)",
  () => {
    let id = countryRiskIds();
    let drop = async () => {};
    let first: Client;
    let second: Client;
    let observer: Client;
    let waiter: number;

    beforeAll(async () => {
      const copy = await copyOfDatabase();
      ({ drop } = copy);
      first = new Client({ connectionString: copy.url });
      second = new Client({ connectionString: copy.url });
      observer = new Client({ connectionString: copy.url });
      await Promise.all([first, second, observer].map((db) => db.connect()));
      waiter = await backendPid(second);
    }, 120_000);

    beforeEach(async () => {
      id = countryRiskIds();
      await first.query("begin");
      await seedCountryRisk(first, id);
      await first.query("commit");
    });

    afterAll(async () => {
      await Promise.all([first, second, observer].map((db) => db.end()));
      await drop();
    });

    const race = async (held: string, late: string) => {
      const one = countryRiskCalls(first, id);
      const two = countryRiskCalls(second, id);
      await first.query("begin");
      await one.must(one.people.admin, held);
      await second.query("begin");
      const waiting = two.ask(two.people.admin, late);
      await waitsOn(observer, waiter, await backendPid(first));
      await first.query("commit");
      const result = await waiting;
      await second.query("commit");

      return result;
    };

    const calls = () => countryRiskCalls(first, id);

    it("a worker whose country is recorded while a policy is adopted is raised by that policy", async () => {
      const late = await race(
        calls().setPolicy([{ country_code: "QM", level: "restricted" }]),
        calls().setCountry(id.pMA, "QM"),
      );

      expect(late.code).toBeNull();
      await expect(workerState(observer, id.pMA)).resolves.toMatchObject({
        level: "restricted",
        source: "country_default",
      });
    });

    it("one of two policies written from the same version wins", async () => {
      const late = await race(
        calls().setPolicy([{ country_code: "QM", level: "restricted" }]),
        calls().setPolicy([{ country_code: "QM", level: "standard" }]),
      );

      expect(late).toMatchObject({
        code: "55000",
        message: "The policy changed since it was read",
      });
    });

    it("one of two lowerings of the same worker wins", async () => {
      const late = await race(
        calls().lower(id.pV, "high_risk", "sensitive"),
        calls().lower(id.pV, "high_risk", "standard"),
      );

      expect(late).toMatchObject({
        code: "55000",
        message: "The level changed since it was read",
      });
      await expect(workerState(observer, id.pV)).resolves.toMatchObject({
        level: "sensitive",
      });
    });

    it("a country recorded while the worker is erased is not kept", async () => {
      await offerErasure(observer);

      const late = await race(
        `erase_person('${id.TA}', '${id.pMA}', '${randomUUID()}', 'Asked for it')`,
        calls().setCountry(id.pMA, "QM"),
      );

      expect(late.code).toBe("P0002");

      const kept = await observer.query(
        "select 1 from private.worker_countries where party_id = $1",
        [id.pMA],
      );

      expect(kept.rows).toEqual([]);
    });

    it("refuses a lowering when Security Clearance is revoked while it waits for the worker lock", async () => {
      const two = countryRiskCalls(second, id);
      const revoker = countryRiskCalls(observer, id);

      await first.query("begin");
      await first.query(
        "select 1 from public.parties where id = $1 for update",
        [id.pV],
      );

      await second.query("begin");

      const waiting = two.ask(
        two.people.admin,
        two.lower(id.pV, "high_risk", "sensitive"),
      );

      await waitsOn(observer, waiter, await backendPid(first));

      await observer.query("begin");
      await revoker.must(
        revoker.people.admin,
        revoker.setRole("tenant_admin", false),
      );
      await observer.query("commit");

      await first.query("commit");
      const result = await waiting;
      await second.query("commit");

      expect(result).toMatchObject({ code: "42501" });
      await expect(workerState(observer, id.pV)).resolves.toMatchObject({
        level: "high_risk",
      });

      const consents = await observer.query(
        "select 1 from private.worker_lowering_consents where tenant_id = $1 and party_id = $2",
        [id.TA, id.pV],
      );

      expect(consents.rows).toEqual([]);
    });

    it("refuses a policy adoption when Security Clearance is revoked while it waits for the policy lock", async () => {
      const one = countryRiskCalls(first, id);
      const two = countryRiskCalls(second, id);
      const revoker = countryRiskCalls(observer, id);

      await first.query("begin");
      await one.must(one.people.admin, one.setCountry(id.pMA, "QM"));

      await second.query("begin");

      const waiting = two.ask(
        two.people.admin,
        two.setPolicy([{ country_code: "QM", level: "restricted" }]),
      );

      await waitsOn(observer, waiter, await backendPid(first));

      await observer.query("begin");
      await revoker.must(
        revoker.people.admin,
        revoker.setRole("tenant_admin", false),
      );
      await observer.query("commit");

      await first.query("commit");
      const result = await waiting;
      await second.query("commit");

      expect(result).toMatchObject({ code: "42501" });

      const versions = await observer.query(
        "select 1 from private.country_risk_versions where tenant_id = $1",
        [id.TA],
      );

      expect(versions.rows).toEqual([]);
    });

    it("refuses closing a review when Security Clearance is revoked while it waits for the policy lock", async () => {
      const one = countryRiskCalls(first, id);
      const two = countryRiskCalls(second, id);
      const revoker = countryRiskCalls(observer, id);

      await first.query("begin");
      await one.must(
        one.people.admin,
        one.setPolicy([{ country_code: "QM", level: "restricted" }]),
      );
      await one.must(one.people.admin, one.setCountry(id.pMA, "QM"));
      await one.must(one.people.admin, one.setCountry(id.pMA, "QN"));
      await first.query("commit");

      const reviewId = readText(
        readColumn((await openReviews(observer, id.pMA))[0], "id"),
      );

      await first.query("begin");
      await one.must(one.people.admin, one.setCountry(id.pM2, "QN"));

      await second.query("begin");
      const waiting = two.ask(two.people.admin, two.keep(reviewId));
      await waitsOn(observer, waiter, await backendPid(first));

      await observer.query("begin");
      await revoker.must(
        revoker.people.admin,
        revoker.setRole("tenant_admin", false),
      );
      await observer.query("commit");

      await first.query("commit");
      const result = await waiting;
      await second.query("commit");

      expect(result).toMatchObject({ code: "42501" });
      await expect(openReviews(observer, id.pMA)).resolves.toMatchObject([
        { id: reviewId },
      ]);
    });
  },
);
