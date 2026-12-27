import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  accountClosedEvent,
  admitHosts,
  attemptGift,
  begin,
  begun,
  claim,
  committedWorld,
  configRead,
  makeDue,
  removeRest2aTenants,
  report,
  requestRow,
  feeFund,
  inTx,
  role,
  seedTwoTenants,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type WorkerFacts = {
  display: string;
  alias: string | null;
  level: "standard" | "sensitive" | "restricted" | "high_risk";
  doNotPublish?: boolean;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 part C item zero, item 48: the config read names the recipient it admitted, by the rule that decides a worker's public name, and reveals nothing more (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function world() {
      const fx = await seedTwoTenants(db);
      const hosts = await admitHosts(db, fx.A);
      const hostsB = await admitHosts(db, fx.B);
      await feeFund(db, fx.A);
      await feeFund(db, fx.B);

      return { fx, hosts, hostsB };
    }

    async function workerWith(side: Side, facts: WorkerFacts) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        `INSERT INTO public.parties
           (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         VALUES ($1, $2, $3, $4, $5, 'manual', $6)`,
        [
          party,
          side.tenant,
          facts.display,
          facts.alias,
          facts.level,
          facts.doNotPublish ?? false,
        ],
      );

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
           VALUES ($1, $2, $3) RETURNING id`,
            [side.tenant, side.entity, party],
          )
        ).rows[0],
      );
    }

    async function fundOf(
      side: Side,
      name: string,
      worker: string | null,
      visibility: "listed" | "direct_link_only" | "hidden" = "direct_link_only",
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [side.tenant, side.entity, name, worker, visibility],
          )
        ).rows[0],
      );
    }

    async function publishedName(side: Side, worker: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT private.worker_published_name($1::uuid, $2::uuid) AS name",
            [side.tenant, worker],
          )
        ).rows[0],
      ).name;
    }

    const nameFor = async (
      host: string,
      targets: { fund?: string; missionary?: string }[],
    ) => {
      const rows = await configRead(db, host, targets);
      expect(rows).toHaveLength(1);

      return readRow(rows[0]).recipient_name;
    };

    it("answers exactly the account, the way back and the recipient's name, and nothing else", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();
        const rows = await configRead(db, hosts.site, [{ fund: fx.A.fund }]);
        expect(rows).toHaveLength(1);
        expect(Object.keys(readRow(rows[0])).sort()).toEqual([
          "connected_account_id",
          "recipient_name",
          "way_back_host",
        ]);
      }));

    it("a worker's name is the one the publication rule gives: the alias, else the display name of a standard or sensitive worker; for a restricted or high-risk worker, which must have an alias, the alias; for a worker who must not be published, no name and no gift (AL-694)", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();

        const cases: [WorkerFacts, string][] = [
          [
            {
              display: "Legal Name One",
              alias: "Field Team North",
              level: "standard",
            },
            "Field Team North",
          ],
          [
            { display: "Ruth  Example", alias: null, level: "standard" },
            "Ruth Example",
          ],
          [
            { display: "Legal Name Two", alias: null, level: "sensitive" },
            "Legal Name Two",
          ],
          [
            {
              display: "Legal Name Three",
              alias: "Partner West",
              level: "restricted",
            },
            "Partner West",
          ],
          [
            {
              display: "Legal Name Four",
              alias: "Partner East",
              level: "high_risk",
            },
            "Partner East",
          ],
        ];

        for (const [facts, expected] of cases) {
          const worker = await workerWith(fx.A, facts);
          const shown = await nameFor(hosts.site, [{ missionary: worker }]);
          expect(shown, facts.display).toBe(expected);
          expect(shown, facts.display).toBe(await publishedName(fx.A, worker));
        }

        const withheld: WorkerFacts[] = [
          {
            display: "Legal Name Five",
            alias: "Field Team South",
            level: "standard",
            doNotPublish: true,
          },
          {
            display: "Legal Name Six",
            alias: null,
            level: "sensitive",
            doNotPublish: true,
          },
        ];

        for (const facts of withheld) {
          const worker = await workerWith(fx.A, facts);
          await expect(
            publishedName(fx.A, worker),
            facts.display,
          ).resolves.toBeNull();
          await expect(
            configRead(db, hosts.site, [{ missionary: worker }]),
            facts.display,
          ).resolves.toEqual([]);
        }
      }));

    it("a non-missionary active non-hidden fund shows its own tenant-chosen name (WP8d PR 1, item 48), a hidden fund is refused, and a fund tied to a worker shows that worker's published name, never its own, or is refused with the worker (AL-694)", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();
        await expect(nameFor(hosts.site, [{ fund: fx.A.fund }])).resolves.toBe(
          "R1a fund",
        );
        await expect(
          nameFor(hosts.site, [
            { fund: await fundOf(fx.A, "Clinic Expansion", null) },
          ]),
        ).resolves.toBe("Clinic Expansion");
        await expect(
          configRead(db, hosts.site, [
            { fund: await fundOf(fx.A, "Hidden Fund", null, "hidden") },
          ]),
        ).resolves.toEqual([]);

        const shown = await workerWith(fx.A, {
          display: "Legal Name Seven",
          alias: "Field Team West",
          level: "standard",
        });

        await expect(
          nameFor(hosts.site, [
            { fund: await fundOf(fx.A, "Legal Name Seven Support", shown) },
          ]),
        ).resolves.toBe("Field Team West");

        const hidden = await workerWith(fx.A, {
          display: "Legal Name Eight",
          alias: "Field Team Hidden",
          level: "standard",
          doNotPublish: true,
        });

        await expect(
          configRead(db, hosts.site, [
            { fund: await fundOf(fx.A, "Legal Name Eight Support", hidden) },
          ]),
        ).resolves.toEqual([]);
      }));

    it("two targets name no one", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();

        const worker = await workerWith(fx.A, {
          display: "Legal Name Nine",
          alias: "Field Team Nine",
          level: "standard",
        });

        await expect(
          nameFor(hosts.site, [{ missionary: worker }, { fund: fx.A.fund }]),
        ).resolves.toBeNull();
      }));

    it("another organization's worker or fund is refused exactly as an id that exists nowhere: no row, so no name and no account", () =>
      inTx(db, async () => {
        const { fx, hosts, hostsB } = await world();

        const theirs = await workerWith(fx.B, {
          display: "Legal Name Ten",
          alias: "Field Team Ten",
          level: "standard",
        });

        await expect(
          nameFor(hostsB.site, [{ missionary: theirs }]),
        ).resolves.toBe("Field Team Ten");

        for (const targets of [
          [{ missionary: theirs }],
          [{ missionary: randomUUID() }],
          [{ fund: fx.B.fund }],
          [{ fund: randomUUID() }],
        ]) {
          await expect(configRead(db, hosts.site, targets)).resolves.toEqual(
            [],
          );
        }
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 part C item zero, item 54: a retry needs capacity only where its attempt is not yet held; each row has its own time; the purge's cutoff is fixed once (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const address = () => `203.0.113.${Math.floor(Math.random() * 250) + 1}`;

    async function world() {
      const fx = await seedTwoTenants(db);
      const hosts = await admitHosts(db, fx.A);
      await feeFund(db, fx.A);

      return { fx, hosts };
    }

    it("a guest attempt filled the address bucket; the same key signed in, with the person bucket empty, is admitted: the address bucket already holds it", () =>
      inTx(db, async () => {
        const { hosts } = await world();
        const from = address();
        const key = randomUUID();
        expect(
          (await attemptGift(db, { host: hosts.site, address: from, key }))
            .admitted,
        ).toBe(true);

        for (let i = 0; i < 29; i += 1) {
          await attemptGift(db, { host: hosts.site, address: from });
        }

        expect(
          (await attemptGift(db, { host: hosts.site, address: from })).admitted,
        ).toBe(false);
        await expect(
          attemptGift(db, {
            host: hosts.site,
            address: from,
            key,
            user: randomUUID(),
          }),
        ).resolves.toEqual({ admitted: true, retry_after_seconds: null });
        expect(
          (
            await attemptGift(db, {
              host: hosts.site,
              address: from,
              user: randomUUID(),
            })
          ).admitted,
        ).toBe(false);
      }));

    it("two attempts in one transaction a moment apart are stored at their own times, not the transaction's", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();
        const from = address();
        await attemptGift(db, { host: hosts.site, address: from });
        await db.query("SELECT pg_sleep(0.05)");
        await attemptGift(db, { host: hosts.site, address: from });
        await role(db, null);

        const times = (
          await db.query(
            `SELECT extract(epoch FROM created_at - now()) * 1000 AS after_start_ms
               FROM private.intake_rate_attempts
              WHERE tenant_id = $1
              ORDER BY created_at`,
            [fx.A.tenant],
          )
        ).rows.map((row: { after_start_ms: string }) =>
          Number(row.after_start_ms),
        );

        expect(times).toHaveLength(2);
        const [first, second] = times;
        assert.isDefined(first);
        assert.isDefined(second);
        expect(second - first).toBeGreaterThanOrEqual(40);

        const fallback = readText(
          readRow(
            (
              await db.query(
                `SELECT column_default FROM information_schema.columns
              WHERE table_schema = 'private' AND table_name = 'intake_rate_attempts'
                AND column_name = 'created_at'`,
              )
            ).rows[0],
          ).column_default,
        );

        expect(fallback).toMatch(/clock_timestamp\(\)/);
      }));

    it("the purge computes its cutoff once, before it reads a row", () =>
      inTx(db, async () => {
        await role(db, null);

        const body = readText(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef('public.purge_intake_attempts()'::regprocedure) AS body",
              )
            ).rows[0],
          ).body,
        );

        const where = body.slice(body.indexOf("WHERE"));
        expect(where).not.toMatch(/clock_timestamp|now\(\)/);
        expect(body).toMatch(
          /:=\s*pg_catalog\.clock_timestamp\(\)\s*-\s*INTERVAL '10 minutes'/,
        );
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 part C fix round F7, item 56: a provider result of unknown reported after a disconnect read its waiting set stays linked to the disconnect task (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const APPLY_SQL = "SELECT public.apply_account_event($1, 1, NULL) AS r";

    const linksOf = async (tenant: string, operation: string) => {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT l.task_id AS task, t.issue_type, l.relationship
             FROM public.mission_control_task_links AS l
             JOIN public.mission_control_tasks AS t ON t.id = l.task_id AND t.tenant_id = l.tenant_id
            WHERE l.tenant_id = $1 AND l.record_id = $2`,
            [tenant, operation],
          )
        ).rows,
      );
    };

    it("a first send claimed, the disconnect links it while sending, then its result comes back unknown: it stays linked to that task, its outcome unknown, and it is never sent again", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const hosts = await admitHosts(db, fx.A);
        await feeFund(db, fx.A);

        const gift = begun(
          await begin(db, {
            host: hosts.site,
            lines: [{ fund: fx.A.fund, amount: 1500 }],
          }),
        );

        await expect(claim(db, gift.operation_id)).resolves.toMatchObject({
          outcome: "claimed",
        });
        const eventId = await accountClosedEvent(db, fx.A);
        await role(db, "service_role");

        const applied = readCommand(
          (await db.query(APPLY_SQL, [eventId])).rows[0],
        );

        await role(db, null);
        expect(applied.status).toBe("disconnected");

        const linked = [
          {
            task: applied.task_id,
            issue_type: "payment_account_disconnected",
            relationship: "provider_request_outcome_unknown_disconnected",
          },
        ];

        await expect(linksOf(fx.A.tenant, gift.operation_id)).resolves.toEqual(
          linked,
        );
        await report(db, gift.operation_id, 1, {
          result: "unknown",
          retry_delay_seconds: 30,
          error_code: "stripe_timeout",
        });
        await expect(linksOf(fx.A.tenant, gift.operation_id)).resolves.toEqual(
          linked,
        );
        await expect(requestRow(db, gift.operation_id)).resolves.toMatchObject({
          outcome_unknown: true,
        });
        await makeDue(db, gift.operation_id);
        await expect(claim(db, gift.operation_id)).resolves.toMatchObject({
          outcome: "binding_inactive",
        });
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 part C item zero, item 59: the 2a harness removes the limit's attempt rows with its world (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("an attempt committed for a world's organization is gone once the world is removed", async () => {
      const { fx } = await committedWorld(db);

      try {
        await db.query(
          "INSERT INTO private.intake_rate_attempts (bucket_digest, key_digest, tenant_id) VALUES ($1, $2, $3), ($4, $2, $5)",
          [
            "c".repeat(64),
            "d".repeat(64),
            fx.A.tenant,
            "e".repeat(64),
            fx.B.tenant,
          ],
        );
      } finally {
        await removeRest2aTenants(db, fx);
      }

      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM private.intake_rate_attempts WHERE tenant_id = ANY($1::uuid[])",
                [[fx.A.tenant, fx.B.tenant]],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    });
  },
);
