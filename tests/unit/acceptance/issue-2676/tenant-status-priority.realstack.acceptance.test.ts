import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { observeQuery } from "./site-fixture";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  BEGIN_SQL,
  asCaller,
  beginArgs,
  launch,
  person,
  pidOf,
  removeRest2aTenants,
  rest2aWorld,
  said,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { readCommand } from "../issue-2681/postgres-result";
import { createProviderSession } from "../shared/provider-session";
import {
  readColumn,
  readInteger,
  readOptionalColumn,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

import type { Fixture, Hosts, Side } from "../issue-2681/wp8a-rest2a-harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const REFUSED = "55000 organization_inactive";
const SUSPEND_BUDGET_MS = 1000;
const STREAM_MS = 2500;
const COMMAND_MS = 200;
const LANES = 4;
const STATUS_CHANGES = 8;

const SOAK_ANSWERS = new Set([
  "gift committed",
  `gift ${REFUSED}`,
  "membership active",
  "membership suspended",
  "money active",
  "money suspended",
  "profile committed",
  "profile 42501",
]);

type World = Side & Hosts;

type Donor = { user: string; tenant: string; assignment: string; id: string };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-55 (SC-10): an operator suspends an organization that never stops working (real stack, committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const operator = randomUUID();
    const fixtures: Fixture[] = [];
    const users: string[] = [operator];
    const spare: World[] = [];
    const opened: Client[] = [];
    const pids = new Map<Client, number>();
    let operatorSession = "";

    beforeAll(async () => {
      await admin.connect();
      await admin.query("insert into auth.users (id) values ($1)", [operator]);
      await admin.query("delete from authz.memberships where user_id = $1", [
        operator,
      ]);
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'fr-55', 'AL-2671 FR-55 suspension operator')",
        [operator],
      );
      operatorSession = await createProviderSession(admin, operator);
    });

    afterEach(async () => {
      await Promise.all(opened.splice(0).map((client) => client.end()));
    });

    afterAll(async () => {
      try {
        const tenants = fixtures.flatMap((fx) => [fx.A.tenant, fx.B.tenant]);
        await admin.query("begin");
        await admin.query("set local session_replication_role = replica");

        for (const table of [
          "public.recurring_provider_ops",
          "public.recurring_item_bindings",
          "public.recurring_line_terms",
          "public.recurring_lines",
          "public.recurring_execution_legs",
          "public.recurring_schedule_epochs",
          "public.recurring_cohorts",
          "public.recurring_groups",
        ]) {
          await admin.query(
            `delete from ${table} where tenant_id = any($1::uuid[])`,
            [tenants],
          );
        }

        await admin.query("commit");

        for (const fx of fixtures) {
          await removeRest2aTenants(admin, fx);
        }

        await admin.query(
          "delete from authz.platform_operators where user_id = $1",
          [operator],
        );
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
      } finally {
        await admin.end();
      }
    });

    async function organization(): Promise<World> {
      const ready = spare.pop();

      if (ready) {
        return ready;
      }

      const world = await rest2aWorld(admin);
      fixtures.push(world.fx);
      spare.push({ ...world.B, ...world.hostsB });

      return { ...world.A, ...world.hostsA };
    }

    async function session() {
      const client = new Client({ connectionString: ADMIN_URL });
      await client.connect();
      opened.push(client);

      return client;
    }

    async function setStatus(
      client: Client,
      tenant: string,
      status: "active" | "suspended" | "closed",
    ) {
      await client.query("begin");
      await client.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
        [
          JSON.stringify({
            sub: operator,
            role: "authenticated",
            aal: "aal2",
            session_id: operatorSession,
          }),
        ],
      );
      await client.query("set local role authenticated");

      const answer = await launch(
        client,
        "select public.set_tenant_status($1::uuid, $2, 'FR-55') as r",
        [tenant, status],
      );

      await client.query(answer.ok ? "commit" : "rollback");

      return said(answer);
    }

    async function openGift(client: Client, world: World) {
      await client.query("begin");
      await client.query(
        "select set_config('app.current_tenant_id', '', true)",
      );
      await client.query("set local role service_role");

      return await launch(
        client,
        BEGIN_SQL,
        beginArgs({
          host: world.site,
          lines: [{ fund: world.fund, amount: 1500 }],
        }),
      );
    }

    async function gift(client: Client, world: World, holdMs = 0) {
      const answer = await openGift(client, world);

      if (answer.ok && holdMs > 0) {
        await client.query("select pg_sleep($1)", [holdMs / 1000]);
      }

      await client.query(answer.ok ? "commit" : "rollback");

      return said(answer);
    }

    async function shareLock(client: Client, tenant: string) {
      const answer = await launch(
        client,
        "select private.share_lock_tenant($1::uuid) as status",
        [tenant],
      );

      return answer.ok
        ? readText(readColumn(answer.rows[0], "status"))
        : said(answer);
    }

    async function waits(client: Client, answer: Promise<unknown>) {
      const pid = pids.get(client);
      const progress = observeQuery(answer);

      for (let i = 0; i < 200 && !progress.settled(); i += 1) {
        const { rows } = await admin.query(
          "select cardinality(pg_blocking_pids($1)) as blockers",
          [pid],
        );

        if (readInteger(readColumn(rows[0], "blockers")) > 0) {
          return true;
        }

        await sleep(20);
      }

      return false;
    }

    async function tracked() {
      const client = await session();
      pids.set(client, await pidOf(client));

      return client;
    }

    async function statusOf(tenant: string) {
      const { rows } = await admin.query(
        "select status from public.tenants where id = $1",
        [tenant],
      );

      return readText(readColumn(rows[0], "status"));
    }

    async function giftsOf(tenant: string) {
      const { rows } = await admin.query(
        "select count(*)::int as gifts from public.donations where tenant_id = $1",
        [tenant],
      );

      return readInteger(readColumn(rows[0], "gifts"));
    }

    async function pendingGift(client: Client, world: World, donor?: Donor) {
      await client.query(
        `insert into public.donations (tenant_id, donor_id, amount, currency, status, intake_format)
         values ($1, $2, 1500, 'usd', 'pending', 'legacy_header')`,
        [world.tenant, donor?.id ?? null],
      );
    }

    async function donorOf(world: World): Promise<Donor> {
      const login = await person(admin, world, { link: true, donor: true });
      users.push(login.user);

      const { rows } = await admin.query(
        "insert into authz.memberships (tenant_id, user_id, role, is_active) values ($1, $2, 'donor', true) returning id",
        [world.tenant, login.user],
      );

      return {
        user: login.user,
        tenant: world.tenant,
        assignment: readRowId(rows[0]),
        id: readText(login.donor),
      };
    }

    async function monthlyGift(world: World, donor: Donor) {
      const group = randomUUID();
      const cohort = randomUUID();
      const leg = randomUUID();
      const line = randomUUID();

      await admin.query(
        `insert into public.recurring_groups
           (tenant_id, id, party_id, donor_id, legal_entity_id, binding_id, provider_account_id, livemode,
            currency, cadence, cover_fees, pm_class, is_anonymous, surface, key_digest, req_digest, needs_proof,
            commitment_status, commitment_revision)
         select $1, $2::uuid, d.party_id, d.id, $4, $5, $6, false, 'usd', 'monthly', false, 'card', false,
                'website', $2::text, 'digest', false, 'active', 1
           from public.donors d where d.id = $3`,
        [
          world.tenant,
          group,
          donor.id,
          world.entity,
          world.binding,
          world.account,
        ],
      );
      await admin.query(
        `insert into public.recurring_cohorts
           (tenant_id, id, group_id, binding_id, provider_account_id, livemode, customer_id, ctrl_state, cohort_rev)
         values ($1, $2, $3, $4, $5, false, 'cus_Example', 'managed', 1)`,
        [world.tenant, cohort, group, world.binding, world.account],
      );
      await admin.query(
        `insert into public.recurring_execution_legs
           (tenant_id, id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, sub_id, is_current)
         values ($1, $2, $3, 1, 1, $4, false, $5, true)`,
        [
          world.tenant,
          leg,
          cohort,
          world.account,
          `sub_${group.replaceAll("-", "")}`,
        ],
      );
      await admin.query(
        `insert into public.recurring_lines
           (tenant_id, id, group_id, legal_entity_id, line_num, fund_id, is_fee_cover, status)
         values ($1, $2, $3, $4, 1, $5, false, 'active')`,
        [world.tenant, line, group, world.entity, world.fund],
      );

      return group;
    }

    async function asDonor(
      client: Client,
      donor: Donor,
      sql: string,
      params: unknown[],
    ) {
      await client.query("begin");
      const answer = await asCaller(client, donor, sql, params);
      await client.query(answer.ok ? "commit" : "rollback");

      return answer;
    }

    it("suspends within a second while 200 ms checkouts overlap without a break, and no checkout is stored after it", async () => {
      const world = await organization();
      const operatorClient = await session();
      const lanes = await Promise.all(Array.from({ length: LANES }, session));
      const checkouts: string[] = [];
      const until = performance.now() + STREAM_MS;

      const stream = lanes.map(async (client, lane) => {
        await sleep((lane * COMMAND_MS) / LANES);

        while (performance.now() < until) {
          checkouts.push(await gift(client, world, COMMAND_MS));
        }
      });

      await sleep(COMMAND_MS * 1.5);
      const asked = performance.now();

      const suspended = await setStatus(
        operatorClient,
        world.tenant,
        "suspended",
      );

      const answered = performance.now();
      await Promise.all(stream);

      expect(suspended).toBe("committed");
      expect(
        answered - asked,
        "the suspension must not wait for the checkouts to stop",
      ).toBeLessThan(SUSPEND_BUDGET_MS);
      expect(new Set(checkouts)).toEqual(new Set(["committed", REFUSED]));
      await expect(giftsOf(world.tenant)).resolves.toBe(
        checkouts.filter((answer) => answer === "committed").length,
      );
      await expect(statusOf(world.tenant)).resolves.toBe("suspended");
    });

    it("puts a checkout that arrives behind a waiting suspension after it, and still lets a donor stop their monthly gift", async () => {
      const world = await organization();
      const donor = await donorOf(world);
      const group = await monthlyGift(world, donor);

      const [first, operatorClient, late, stopping] = await Promise.all([
        tracked(),
        tracked(),
        tracked(),
        tracked(),
      ]);

      const held = await openGift(first, world);
      expect(said(held)).toBe("committed");
      const suspended = setStatus(operatorClient, world.tenant, "suspended");
      await expect(
        waits(operatorClient, suspended),
        "the suspension waits for the checkout already under way",
      ).resolves.toBe(true);

      const lateGift = gift(late, world);
      await expect(
        waits(late, lateGift),
        "a later checkout must queue behind the waiting suspension",
      ).resolves.toBe(true);

      const stopped = asDonor(
        stopping,
        donor,
        "select public.cancel_recurring($1, $2, 1, $3) as r",
        [world.tenant, group, randomUUID()],
      );

      await expect(waits(stopping, stopped)).resolves.toBe(true);

      await first.query("commit");
      await expect(suspended).resolves.toBe("committed");
      await expect(lateGift).resolves.toBe(REFUSED);
      const stop = await stopped;
      expect(stop, `${stop.code} ${stop.message}`).toMatchObject({ ok: true });
      expect(readCommand(stop.rows[0])).toMatchObject({
        outcome: "queued",
        status: "stop_pending",
      });
      await expect(statusOf(world.tenant)).resolves.toBe("suspended");
      await expect(giftsOf(world.tenant)).resolves.toBe(1);
    });

    it("lets a command that already holds the organization take it again while a suspension waits", async () => {
      const world = await organization();

      const [member, operatorClient] = await Promise.all([
        tracked(),
        tracked(),
      ]);

      await member.query("begin");

      const { rows } = await member.query(
        "select private.lock_tenant($1::uuid) as status",
        [world.tenant],
      );

      expect(readOptionalColumn(rows[0], "status")).toBe("active");
      const suspended = setStatus(operatorClient, world.tenant, "suspended");
      await expect(waits(operatorClient, suspended)).resolves.toBe(true);
      await expect(shareLock(member, world.tenant)).resolves.toBe("active");
      await member.query("commit");
      await expect(suspended).resolves.toBe("committed");
    });

    it("suspends past work that has stored a row but not yet asked for the organization, which then sees it suspended", async () => {
      const world = await organization();

      const [worker, operatorClient] = await Promise.all([
        tracked(),
        tracked(),
      ]);

      await worker.query("begin");
      await pendingGift(worker, world);
      const suspended = setStatus(operatorClient, world.tenant, "suspended");
      await expect(waits(operatorClient, suspended)).resolves.toBe(false);
      await expect(shareLock(worker, world.tenant)).resolves.toBe("suspended");
      await worker.query("rollback");
      await expect(suspended).resolves.toBe("committed");
    });

    it("finishes a donor's profile change, money work on the same donor and a suspension that all meet", async () => {
      const world = await organization();
      const donor = await donorOf(world);

      const [worker, portal, operatorClient] = await Promise.all([
        tracked(),
        tracked(),
        tracked(),
      ]);

      await worker.query("begin");
      await pendingGift(worker, world, donor);

      const saved = asDonor(
        portal,
        donor,
        "select public.update_donor_portal_profile($1, '{}', $2) as r",
        [world.tenant, JSON.stringify({ phone: "555-0100" })],
      );

      await expect(
        waits(portal, saved),
        "the profile change holds the organization and waits for the donor",
      ).resolves.toBe(true);
      const suspended = setStatus(operatorClient, world.tenant, "suspended");
      await expect(waits(operatorClient, suspended)).resolves.toBe(true);
      await expect(shareLock(worker, world.tenant)).resolves.toBe("active");
      await worker.query("commit");
      const save = await saved;
      expect(save, `${save.code} ${save.message}`).toMatchObject({ ok: true });
      await expect(suspended).resolves.toBe("committed");
    });

    it.each(["the default answer first", "the suspension first"])(
      "finishes a new default deductibility answer, a suspension and a checkout that all meet, %s",
      async (order) => {
        const world = await organization();
        const administrator = await staff(admin, world, "admin");
        users.push(administrator.user);

        const [checkout, settings, operatorClient] = await Promise.all([
          tracked(),
          tracked(),
          tracked(),
        ]);

        const held = await openGift(checkout, world);
        expect(said(held)).toBe("committed");

        const setDefault = async () => {
          await settings.query("begin");

          const answer = await asCaller(
            settings,
            administrator,
            "select public.set_deductibility_default($1, null, 'non_deductible', 'Reviewed with the office') as r",
            [world.tenant],
          );

          await settings.query(answer.ok ? "commit" : "rollback");

          return answer.ok ? "committed" : answer.code;
        };

        const suspend = () =>
          setStatus(operatorClient, world.tenant, "suspended");

        const [first, second] =
          order === "the default answer first"
            ? [
                { client: settings, run: setDefault },
                { client: operatorClient, run: suspend },
              ]
            : [
                { client: operatorClient, run: suspend },
                { client: settings, run: setDefault },
              ];

        const earlier = first.run();
        await expect(waits(first.client, earlier)).resolves.toBe(true);
        const later = second.run();
        await expect(waits(second.client, later)).resolves.toBe(true);
        await checkout.query("commit");

        const answers = await Promise.all([earlier, later]);

        expect(answers).toEqual(
          order === "the default answer first"
            ? ["committed", "committed"]
            : ["committed", "42501"],
        );
        await expect(statusOf(world.tenant)).resolves.toBe("suspended");
      },
    );

    it("still makes a closure wait for work in flight, then refuses it over the gift that work stored", async () => {
      const world = await organization();

      const [worker, operatorClient] = await Promise.all([
        tracked(),
        tracked(),
      ]);

      await worker.query("begin");
      await pendingGift(worker, world);
      const closed = setStatus(operatorClient, world.tenant, "closed");
      await expect(
        waits(operatorClient, closed),
        "a closure must wait for a gift that is not committed yet",
      ).resolves.toBe(true);
      await expect(shareLock(worker, world.tenant)).resolves.toBe("active");
      await worker.query("commit");
      await expect(closed).resolves.toBe("40001 tenant_has_active_obligations");
      await expect(statusOf(world.tenant)).resolves.toBe("active");
    });

    it("never deadlocks or times out while checkouts, membership work and money work meet repeated suspensions", async () => {
      const world = await organization();
      const donors = [await donorOf(world), await donorOf(world)];
      const operatorClient = await session();
      const answers = new Set<string>();
      const changed = new AbortController();
      await operatorClient.query("set deadlock_timeout = '50ms'");

      const lanesOf = (donor: Donor) => [
        async (client: Client) => {
          answers.add(`gift ${await gift(client, world, 20)}`);
        },
        async (client: Client) => {
          await client.query("begin");
          await client.query("select private.lock_tenant($1::uuid)", [
            world.tenant,
          ]);
          await client.query("select pg_sleep(0.01)");
          answers.add(`membership ${await shareLock(client, world.tenant)}`);
          await client.query("commit");
        },
        async (client: Client) => {
          await client.query("begin");
          await pendingGift(client, world, donor);
          await client.query("select pg_sleep(0.01)");
          answers.add(`money ${await shareLock(client, world.tenant)}`);
          await client.query("rollback");
          await sleep(20);
        },
        async (client: Client) => {
          const saved = await asDonor(
            client,
            donor,
            "select public.update_donor_portal_profile($1, '{}', $2) as r",
            [world.tenant, JSON.stringify({ phone: "555-0101" })],
          );

          answers.add(`profile ${saved.ok ? "committed" : saved.code}`);
        },
      ];

      const running = donors.flatMap(lanesOf).map(async (step) => {
        const client = await session();
        await client.query("set deadlock_timeout = '50ms'");

        while (!changed.signal.aborted) {
          await step(client);
        }
      });

      const changes: string[] = [];

      try {
        for (let i = 0; i < STATUS_CHANGES; i += 1) {
          changes.push(
            await setStatus(
              operatorClient,
              world.tenant,
              i % 2 === 0 ? "suspended" : "active",
            ),
          );
          await sleep(50);
        }
      } finally {
        changed.abort();
        await Promise.all(running);
      }

      expect(changes).toEqual(
        Array.from({ length: STATUS_CHANGES }, () => "committed"),
      );
      expect(
        [...answers].filter((answer) => !SOAK_ANSWERS.has(answer)),
      ).toEqual([]);
      expect(answers).toContain("gift committed");
    });
  },
);
