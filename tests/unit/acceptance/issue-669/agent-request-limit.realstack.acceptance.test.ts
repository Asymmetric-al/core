import { createHash } from "node:crypto";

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

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  enterAs,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import { stopAgent } from "./agent-commands-harness";
import {
  books,
  connect,
  issueToken,
  otherOrganization,
  renameWebsite,
} from "./agent-proof-harness";
import {
  ADMITTED,
  TAKE,
  answerOf,
  asServer,
  auditOf,
  countsOf,
  fill,
  refusedFor,
} from "./agent-reads-harness";

const UNKNOWN = createHash("sha256").update("nobody's token").digest();

const LIMIT = 60;

const TOGETHER = 80;

const ELSEWHERE = "b.example";

async function newWorld(db: Client) {
  const world = await books(db);

  return { ...world, connected: await connect(db, world) };
}

type World = Awaited<ReturnType<typeof newWorld>>;

async function expiredToken(db: Client, { tenant, connected }: World) {
  await db.query(
    "UPDATE authz.agent_tokens SET refresh_used_at = now() WHERE id = $1",
    [connected.token],
  );

  return await issueToken(
    db,
    tenant,
    connected.connection,
    new Date(Date.now() - 1000).toISOString(),
  );
}

const take = async (
  db: Client,
  { website, connected }: Pick<World, "website" | "connected">,
  {
    digest = connected.digest,
    address = website.host,
  }: { digest?: Buffer | null; address?: string | null } = {},
) => answerOf(await asServer(db, TAKE, [digest, address]));

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: how often one agent may ask in a minute",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const withWorld = (work: (world: World) => Promise<void>) =>
      inTx(db, async () => {
        await work(await newWorld(db));
      });

    it("admits sixty requests of a live token and says when the next may come", () =>
      withWorld(async (world) => {
        await fill(db, world, "live", { requests: LIMIT - 1, secondsAgo: 20 });
        await expect(take(db, world)).resolves.toEqual(ADMITTED);

        const waiting = await take(db, world);

        expect(waiting).toMatchObject({ outcome: "wait" });
        expect(waiting).toHaveProperty(
          "retry_after_seconds",
          expect.toSatisfy((seconds: number) => seconds > 30 && seconds <= 40),
        );
        await expect(countsOf(db, world.agent.id)).resolves.toEqual([
          { bucket: "live", requests: LIMIT + 1 },
        ]);
      }));

    it("still counts the same minute two seconds before its end", () =>
      withWorld(async (world) => {
        await fill(db, world, "live", { secondsAgo: 58 });

        const waiting = await take(db, world);

        expect(waiting).toMatchObject({ outcome: "wait" });
        expect(waiting).toHaveProperty(
          "retry_after_seconds",
          expect.toBeOneOf([1, 2]),
        );
      }));

    it.each(["live", "refused"] as const)(
      "keeps when the last request of the count %s came, whether it was admitted or not",
      (bucket) =>
        withWorld(async (world) => {
          const asked = bucket === "live" ? {} : { address: ELSEWHERE };

          for (const requests of [1, LIMIT]) {
            await fill(db, world, bucket, { requests });
            await db.query(
              "UPDATE private.agent_request_counts SET last_request_at = now() - interval '1 day' WHERE service_account_id = $1",
              [world.agent.id],
            );
            const answer = await take(db, world, asked);
            expect(JSON.stringify(answer) === JSON.stringify(ADMITTED)).toBe(
              requests < LIMIT,
            );
            await role(db, null);

            const { rows } = await db.query(
              "SELECT last_request_at >= now() AS moved FROM private.agent_request_counts WHERE service_account_id = $1",
              [world.agent.id],
            );

            expect(rows).toEqual([{ moved: true }]);
          }
        }),
    );

    it("starts a new minute when the last one is over, or lies in the future", () =>
      withWorld(async (world) => {
        for (const secondsAgo of [61, -5]) {
          await fill(db, world, "live", { requests: 500, secondsAgo });
          await expect(take(db, world)).resolves.toEqual(ADMITTED);
          await expect(countsOf(db, world.agent.id)).resolves.toEqual([
            { bucket: "live", requests: 1 },
          ]);
        }
      }));

    it("counts all connections of one agent together, and each agent apart", () =>
      withWorld(async (world) => {
        const second = await connect(db, world);
        const other = await newWorld(db);
        await fill(db, world, "live");
        await expect(
          take(db, { ...world, connected: second }),
        ).resolves.toMatchObject({ outcome: "wait" });
        await expect(take(db, other)).resolves.toEqual(ADMITTED);
      }));

    it("admits a live token while another token of the same agent has filled its own count, and the other way round", () =>
      withWorld(async (world) => {
        const expired = await expiredToken(db, world);

        await fill(db, world, "refused");
        await expect(
          take(db, world, { digest: expired.digest }),
        ).resolves.toEqual(refusedFor("credential"));
        await expect(take(db, world)).resolves.toEqual(ADMITTED);
        await fill(db, world, "refused", { requests: 0 });
        await fill(db, world, "live");
        await expect(
          take(db, world, { digest: expired.digest }),
        ).resolves.toEqual(ADMITTED);
        await expect(take(db, world)).resolves.toMatchObject({
          outcome: "wait",
        });
      }));

    it("answers every token that isn't live at its own address like an unknown one, past the limit", () =>
      withWorld(async (world) => {
        const { ben, agent } = world;
        const ended = await connect(db, world);
        const old = await connect(db, world, { host_generation: "1" });
        await role(db, null);
        await db.query(
          "UPDATE authz.agent_connections SET ended_at = now(), end_cause = 'person' WHERE id = $1",
          [ended.connection],
        );

        const expired = await expiredToken(db, world);

        const shown = [
          { digest: ended.digest },
          { digest: old.digest },
          { digest: expired.digest },
          { address: ELSEWHERE },
          { address: null },
          { address: "" },
        ];

        for (const asked of shown) {
          await fill(db, world, "refused", { requests: 0 });
          await expect(take(db, world, asked)).resolves.toEqual(ADMITTED);
        }

        const unknown = [
          await take(db, world, { digest: UNKNOWN }),
          await take(db, world, { digest: null }),
        ];

        await fill(db, world, "refused");

        const full: unknown[] = [];

        for (const asked of shown) {
          full.push(await take(db, world, asked));
        }

        await db.query("SAVEPOINT renamed");
        await renameWebsite(db, world.website);
        full.push(await take(db, world));
        await db.query("ROLLBACK TO SAVEPOINT renamed");
        expect((await stopAgent(db, ben, agent.id)).ok).toBe(true);
        full.push(await take(db, world));
        expect(unknown[0]).toEqual(refusedFor("credential"));
        expect(
          new Set(
            [...unknown, ...full].map((answer) => JSON.stringify(answer)),
          ),
        ).toHaveProperty("size", 1);
      }));

    it("leaves no row for an unknown token", () =>
      withWorld(async (world) => {
        await take(db, world, { digest: UNKNOWN });
        await expect(countsOf(db, world.agent.id)).resolves.toEqual([]);
      }));

    it.each(["live", "refused"] as const)(
      "writes one audit row for a full minute of the count %s, with the agent, its token and its owner",
      (bucket) =>
        withWorld(async (world) => {
          const { tenant, anna, agent, connected } = world;
          const asked = bucket === "live" ? {} : { address: ELSEWHERE };
          await fill(db, world, bucket);
          await take(db, world, asked);
          await take(db, world, asked);
          await take(db, world, asked);

          const row = {
            user_id: anna.user,
            resource_type: "service_account",
            resource_id: agent.id,
            acted_by_agent: agent.id,
            token_id: connected.token,
            human_owner_id: anna.user,
            details: {
              bucket,
              limit: LIMIT,
              connection_id: connected.connection,
            },
          };

          await expect(
            auditOf(db, tenant, "agent_request_limited"),
          ).resolves.toEqual([row]);
          await fill(db, world, bucket, { secondsAgo: 61, requests: 500 });
          await take(db, world, asked);
          await expect(
            auditOf(db, tenant, "agent_request_limited"),
          ).resolves.toHaveLength(1);
        }),
    );

    it("shows an organization its own counts only, and refuses a count for another one's agent", () =>
      withWorld(async (world) => {
        await take(db, world);
        const south = await otherOrganization(db);
        await enterAs(db, "tenant_guard", south.tenant);
        await expect(
          attempt(db, "SELECT 1 AS n FROM private.agent_request_counts"),
        ).resolves.toEqual({ ok: true, rows: [] });

        const add =
          "INSERT INTO private.agent_request_counts VALUES ($1, $2, 'refused', now(), 1, now())";

        await expect(
          attempt(db, add, [world.tenant, world.agent.id]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(
          attempt(db, add, [south.tenant, world.agent.id]),
        ).resolves.toMatchObject({ ok: false, code: "23503" });
        await role(db, null);
      }));

    it.each([
      [
        "a third kind of count",
        "agent_request_counts_bucket_check",
        ["other", 1],
      ],
      [
        "fewer than no requests",
        "agent_request_counts_requests_check",
        ["live", -1],
      ],
    ] as const)("refuses %s", (_name, constraint, [bucket, requests]) =>
      withWorld(async (world) => {
        await expect(
          db.query(
            "INSERT INTO private.agent_request_counts VALUES ($1, $2, $3, now(), $4, now())",
            [world.tenant, world.agent.id, bucket, requests],
          ),
        ).rejects.toMatchObject({ code: "23514", constraint });
      }),
    );

    it("keeps two rows for each agent at most", () =>
      withWorld(async (world) => {
        for (let turn = 0; turn < 3; turn += 1) {
          await take(db, world);
          await take(db, world, { address: ELSEWHERE });
          await fill(db, world, "live", { secondsAgo: 90 });
          await fill(db, world, "refused", { secondsAgo: 90 });
        }

        await expect(countsOf(db, world.agent.id)).resolves.toHaveLength(2);
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: requests of one agent at the same moment (committed sessions)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });

    const sessions = Array.from(
      { length: 8 },
      () => new Client({ connectionString: ADMIN_URL }),
    );

    const worlds: World[] = [];

    beforeAll(async () => {
      await Promise.all([admin, ...sessions].map((client) => client.connect()));
    });

    beforeEach(async () => {
      await admin.query("BEGIN");
      worlds.push(await newWorld(admin));
      await admin.query("COMMIT");
    });

    afterEach(async () => {
      for (const { tenant, anna, ben } of worlds.splice(0)) {
        await removeTenantsAndLogins(admin, {
          tenants: [tenant],
          users: [anna.user, ben.user].map((user) => readText(user)),
        });
      }
    });

    afterAll(async () => {
      await Promise.all([admin, ...sessions].map((client) => client.end()));
    });

    const outcomes = (answers: readonly unknown[]) => {
      const counted: Record<string, number> = {};

      for (const answer of answers) {
        const name = JSON.stringify(answer).replace(/:\d+/, ":n");
        counted[name] = (counted[name] ?? 0) + 1;
      }

      return counted;
    };

    it("admits exactly sixty of eighty, for a live token and for an ended one, and writes one audit row each", async () => {
      const world = worlds[0];

      if (!world) {
        throw new Error("no world was made");
      }

      const { tenant, website, connected } = world;
      await admin.query("BEGIN");
      await fill(admin, world, "live", { requests: 0 });
      await fill(admin, world, "refused", { requests: 0 });
      await admin.query("COMMIT");

      const lanes = sessions.map(() =>
        Array.from({ length: TOGETHER / sessions.length }, () => [
          website.host,
          ELSEWHERE,
        ]).flat(),
      );

      const answers: { address: string; answer: unknown }[] = [];

      await Promise.all(
        sessions.map(async (session, lane) => {
          await session.query("SET ROLE service_role");

          for (const address of lanes[lane] ?? []) {
            const { rows } = await session.query<{ r: unknown }>(TAKE, [
              connected.digest,
              address,
            ]);

            answers.push({ address, answer: rows[0]?.r });
          }

          await session.query("RESET ROLE");
        }),
      );

      const at = (place: string) =>
        outcomes(
          answers.flatMap(({ address, answer }) =>
            address === place ? [answer] : [],
          ),
        );

      expect(at(website.host)).toEqual({
        '{"outcome":"admitted"}': LIMIT,
        '{"outcome":"wait","retry_after_seconds":n}': TOGETHER - LIMIT,
      });
      expect(at(ELSEWHERE)).toEqual({
        '{"outcome":"admitted"}': LIMIT,
        '{"reason":"credential","outcome":"agent_refused"}': TOGETHER - LIMIT,
      });
      await expect(
        auditOf(admin, tenant, "agent_request_limited"),
      ).resolves.toHaveLength(2);
    }, 60_000);
  },
);
