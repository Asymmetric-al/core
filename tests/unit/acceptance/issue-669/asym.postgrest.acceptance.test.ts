import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import { giftIn } from "../issue-1041/accounting-release-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { outcomeOf, seeded } from "../issue-2681/wp8a-rest1-harness";
import { LAST_MONTH, chartFor } from "../issue-3702/accounting-reports-book";
import {
  GRAPH,
  NO_WORDS_TO_A_FUND,
  NO_WORDS_TO_MISSIONARIES,
  decided,
  missionBooks,
} from "../issue-3702/missionary-gifts-harness";
import {
  confirmNativePolicy,
  rowsOf,
} from "../issue-3702/native-books-harness";
import { released } from "../issue-3702/posted-gifts-harness";
import { humanFacts, reportForAgent } from "./accounting-comparison";
import { grantRows, made, setRights } from "./agent-commands-harness";
import { connect, websiteOf } from "./agent-proof-harness";
import { agentWithBooks, auditOf } from "./agent-reads-harness";
import { CORE, annaAllows, asAnna, corePaths, wire } from "./core-on-the-stack";
import type { OpenCore } from "./core-on-the-stack";
import { requireLocalStack } from "./local-stack";
import { one } from "./nhi-harness";
import { signInForReal } from "./real-sign-in";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const anon = process.env.WP3_TENANT_IT_ANON_KEY;
const ready = [url, database, service, anon].every(Boolean);

const REPORT = `accounting report read --last-month ${LAST_MONTH} --json`;
const GAPS = `accounting report-gaps read --last-month ${LAST_MONTH} --json`;

async function releasedGifts(db: Client, host: string) {
  const { org, program, ada } = await missionBooks(db);
  await confirmNativePolicy(db, org, {
    gifts_held_as_agent: "accepted_terms_decide",
  });
  await giftIn(db, org, -1, [{ amount: 4000, missionary: ada }], 3);
  const ordinary = await giftIn(db, org, -1, [{ amount: 5000 }], 4);
  await decided(db, org, program, NO_WORDS_TO_MISSIONARIES, {
    p_held_as: "agent",
  });
  await decided(db, org, org.fund, NO_WORDS_TO_A_FUND);
  await released(db, org, {}, LAST_MONTH);

  const world = {
    tenant: org.tenant,
    north: org.entity,
    anna: org.admin,
    ben: org.finance,
    agent: await made(db, org.admin),
    website: await websiteOf(db, org.tenant, host),
  };

  return {
    ...world,
    book: {
      org,
      general: org.fund,
      relief: program,
      chart: await chartFor(db, org),
    },
    connected: await connect(db, world),
    ordinary,
  };
}

async function staffAndBooks(db: Client, tenant: string) {
  const records: Record<string, unknown[]> = {};

  for (const table of [
    "authz.memberships",
    "authz.assignment_legal_entity_grants",
    "public.donations",
    "public.posted_gifts",
    "public.posted_gift_lines",
    "public.posted_gift_entries",
    ...GRAPH,
  ]) {
    records[table] = await rowsOf(db, table, [tenant]);
  }

  return records;
}

async function reportBlockedByThisTransaction(db: Client) {
  await db.query("SELECT pg_stat_clear_snapshot()");

  const { waiting } = await one(
    db,
    `SELECT EXISTS (
       SELECT FROM pg_stat_activity
        WHERE datname = current_database() AND state = 'active'
          AND wait_event_type = 'Lock'
          AND query ~ '\\magent_read_accounting_report\\M'
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
     ) AS waiting`,
  );

  return waiting;
}

function expectReleasedGifts(
  { report, gaps }: Awaited<ReturnType<typeof humanFacts>>,
  { book, north }: OpenCore["world"],
) {
  expect(report).toMatchObject({
    legalEntityId: north,
    lastMonth: LAST_MONTH,
    mark: { entries: 2 },
  });
  expect(gaps).toMatchObject({
    legalEntityId: north,
    entries: 2,
    giftsNotReleased: 0,
    giftsChanged: 0,
  });
  const { accounts, figures } = report;

  const roles = new Map(
    accounts.map(({ accountId, accountRole }) => [accountId, accountRole]),
  );

  const postings = figures.map(
    ({ accountId, fundId, beforeCents, debitCents, creditCents }) => [
      roles.get(accountId),
      fundId,
      beforeCents,
      debitCents,
      creditCents,
    ],
  );

  expect(postings).toHaveLength(4);
  expect(postings).toEqual(
    expect.arrayContaining([
      ["processor_clearing", book.relief, 0, 4000, 0],
      ["processor_clearing", book.general, 0, 5000, 0],
      ["agent_gift_liability", book.relief, 0, 0, 4000],
      ["contribution_income", book.general, 0, 0, 5000],
    ]),
  );
  expect(figures.reduce((sum, figure) => sum + figure.debitCents, 0)).toBe(
    9000,
  );
}

test.runIf(process.env.GITHUB_JOB === "local-supabase")(
  "the local-supabase job names the stack of this suite (fails, never skips)",
  () => expect(ready).toBe(true),
);

describe.skipIf(!ready)("AL-2898: asym on a real stack", () => {
  const db = new Client({ connectionString: database });
  let core: OpenCore["core"];
  let cli: typeof import("../../packages/cli/asym-and-core");

  beforeAll(async () => {
    assert(url && service && anon);
    requireLocalStack(url, db);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anon);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anon);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", service);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
    vi.stubEnv("AGENT_CONNECTIONS_ISSUER", CORE);
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    core = await corePaths();
    cli = await import("../../packages/cli/asym-and-core");
    await db.connect();

    const { kind } = await one(
      db,
      "SELECT platform.environment_kind() AS kind",
    );

    if (kind !== "disposable") {
      throw new Error("The CLI fixture requires a disposable database");
    }
  }, 90_000);

  afterEach(async () => {
    await db.query("ROLLBACK");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();

    try {
      await removeTenantsAndLogins(db, seeded);
    } finally {
      await db.end();
    }
  }, 60_000);

  const open = async <World extends OpenCore["world"]>(
    prepare: (db: Client, host: string) => Promise<World>,
  ) => {
    assert(url && anon);
    await db.query("BEGIN");
    const world = await prepare(db, `a-${randomUUID()}.example`);

    if (!seeded.tenants.includes(world.tenant)) {
      seeded.tenants.push(world.tenant);
    }

    await db.query("COMMIT");

    const session = await signInForReal(
      db,
      { url, anon },
      { user: world.anna.user, tenant: world.tenant },
    );

    const here = { core, world, session };

    const web = async (address: string, init: RequestInit) =>
      await wire(here, address, init);

    const home = await cli.newHome();
    onTestFinished(() => rm(home, { recursive: true, force: true }));

    return { here, web, home };
  };

  const signedIn = async ({
    here,
    web,
    home,
  }: Awaited<ReturnType<typeof open>>) => {
    let connection: string | null = null;

    const answer = await cli.asym(
      home,
      `auth login --address https://${here.world.website.host}/api/mcp`,
      {
        web,
        person: async (page) => {
          const allowed = await annaAllows(here, page);
          ({ connection } = allowed);

          return await fetch(allowed.back);
        },
      },
    );

    expect(answer).toMatchObject({ exit: 0, err: "" });
    expect(JSON.parse(answer.out)).toMatchObject({
      address: here.world.website.host,
      connected: true,
      rights: ["accounting.view"],
    });

    return connection;
  };

  const endOf = async (connection: string | null) =>
    await one(
      db,
      "SELECT client_id, end_cause FROM authz.agent_connections WHERE id = $1",
      [connection],
    );

  it("matches Anna's books and pending correction (#1091) through MCP until she removes the grant", async () => {
    const client = await open(releasedGifts);
    const { here, home, web } = client;
    const { agent, book, ordinary } = here.world;
    const connection = await signedIn(client);

    const sameFacts = async () => {
      const facts = await humanFacts(here);
      const printed = await cli.asym(home, REPORT, { web });
      expect(printed).toMatchObject({ exit: 0, err: "" });
      expect(JSON.parse(printed.out)).toStrictEqual(reportForAgent(facts));
      const missing = await cli.asym(home, GAPS, { web });
      expect(missing).toMatchObject({ exit: 0, err: "" });
      expect(JSON.parse(missing.out)).toStrictEqual({
        answer: { gaps: facts.gaps },
      });

      return facts;
    };

    const before = await sameFacts();
    expectReleasedGifts(before, here.world);

    await db.query("BEGIN");
    const giving = effectsKit(db);
    await giving.directCorrections(book.org.admin);
    await giving.correct(book.org.admin, ordinary, "amount_correction", {
      amountCents: 4500,
    });
    await db.query("COMMIT");
    const corrected = await sameFacts();
    expect(corrected).toStrictEqual({
      report: before.report,
      gaps: { ...before.gaps, giftsChanged: 1 },
    });

    const rights =
      await import("../../../../packages/api/src/admin/agents/set-rights");

    const removed = await rights.POST(
      asAnna(here, "rights", {
        agentId: agent.id,
        capabilities: [],
        expiresAt: null,
        updatedAt: agent.version,
      }),
    );

    expect(removed.status).toBe(200);
    await expect(removed.json()).resolves.toEqual({
      agentId: agent.id,
      changed: true,
    });

    for (const command of [REPORT, GAPS]) {
      const refused = await cli.asym(home, command, { web });
      expect(refused).toMatchObject({ exit: 12, out: "" });
      expect(cli.problemIn(refused.err).code).toBe("not_allowed");
    }

    await expect(endOf(connection)).resolves.toEqual({
      client_id: "asym",
      end_cause: null,
    });
    await expect(humanFacts(here)).resolves.toStrictEqual(corrected);

    await expect(cli.asym(home, "auth logout", { web })).resolves.toMatchObject(
      {
        exit: 0,
        err: "",
      },
    );
    await expect(endOf(connection)).resolves.toEqual({
      client_id: "asym",
      end_cause: "client",
    });
  }, 90_000);

  const reportDuringWithdrawal = async (ending: "COMMIT" | "ROLLBACK") => {
    const client = await open(releasedGifts);
    const { here, home, web } = client;
    const { agent, anna, tenant } = here.world;
    const connection = await signedIn(client);

    const { id: tokenId } = await one(
      db,
      "SELECT id FROM authz.agent_tokens WHERE tenant_id = $1 AND connection_id = $2",
      [tenant, connection],
    );

    const before = await humanFacts(here);
    expectReleasedGifts(before, here.world);
    const expected = reportForAgent(before);
    const allowed = await cli.asym(home, REPORT, { web });
    expect(allowed).toMatchObject({ exit: 0, err: "" });
    expect(JSON.parse(allowed.out)).toStrictEqual(expected);

    const records = await staffAndBooks(db, tenant);
    expect(records["public.posted_gifts"]).toHaveLength(2);
    expect(records["authz.memberships"]).toContainEqual(
      expect.objectContaining({
        id: anna.assignment,
        user_id: anna.user,
        is_active: true,
        role: "staff",
      }),
    );

    await db.query("BEGIN");

    const change = await setRights(db, anna, agent.id, {
      capabilities: [],
      version: agent.version,
    });

    expect(outcomeOf(change)).toMatchObject({ changed: true });

    const replies: { status: number; body: unknown }[] = [];

    const pending = cli.asym(home, REPORT, {
      web: async (address, init) => {
        const response = await web(address, init);

        if (new URL(address).pathname === "/api/mcp") {
          replies.push({
            status: response.status,
            body: await response.clone().json(),
          });
        }

        return response;
      },
    });

    try {
      await expect
        .poll(() => reportBlockedByThisTransaction(db), { timeout: 5000 })
        .toBe(true);
      await db.query(ending);
    } catch (error) {
      await db.query("ROLLBACK");
      await pending;
      throw error;
    }

    const printed = await pending;
    const revoked = ending === "COMMIT";

    const grant = {
      capability: "accounting.view",
      giver: anna.assignment,
      expires_at: null,
    };

    await expect(grantRows(db, agent.id)).resolves.toEqual(
      revoked ? [] : [grant],
    );

    const changed = {
      user_id: anna.user,
      resource_id: agent.id,
      acted_by_agent: null,
      details: {
        assignment_id: anna.assignment,
        from: { capabilities: ["accounting.view"] },
        to: { capabilities: [] },
      },
    };

    const refusal = {
      user_id: anna.user,
      resource_type: "service_account",
      resource_id: agent.id,
      acted_by_agent: agent.id,
      human_owner_id: anna.user,
      token_id: tokenId,
      details: {
        connection_id: connection,
        cause: "grant",
        reason: "right",
        right: "accounting.view",
      },
    };

    await expect(
      auditOf(db, tenant, "agent_rights_changed"),
    ).resolves.toMatchObject(revoked ? [changed] : []);
    await expect(
      auditOf(db, tenant, "agent_request_refused"),
    ).resolves.toStrictEqual(revoked ? [refusal] : []);
    await expect(endOf(connection)).resolves.toEqual({
      client_id: "asym",
      end_cause: null,
    });
    await expect(humanFacts(here)).resolves.toStrictEqual(before);
    await expect(staffAndBooks(db, tenant)).resolves.toStrictEqual(records);

    return { expected, printed, replies };
  };

  it("refuses the waiting CLI report without data or changes to Anna's access and books when she withdraws the grant (#2682)", async () => {
    const { printed, replies } = await reportDuringWithdrawal("COMMIT");
    const text: unknown = expect.stringMatching(/\S/);

    expect(printed).toMatchObject({ exit: 12, out: "" });
    expect(JSON.parse(printed.err)).toStrictEqual({
      error: { code: "not_allowed", message: text, suggestion: text },
    });
    expect(replies).toStrictEqual([
      {
        status: 403,
        body: {
          jsonrpc: "2.0",
          id: text,
          error: { code: 1, message: text },
        },
      },
    ]);
  }, 90_000);

  it("returns Anna's unchanged report when her grant withdrawal rolls back while the CLI waits (#2682)", async () => {
    const { expected, printed, replies } =
      await reportDuringWithdrawal("ROLLBACK");

    expect(printed).toMatchObject({ exit: 0, err: "" });
    expect(JSON.parse(printed.out)).toStrictEqual(expected);
    expect(replies).toMatchObject([
      {
        status: 200,
        body: { result: { isError: false, structuredContent: expected } },
      },
    ]);
  }, 90_000);

  it("stops a pending report when Anna connects a different agent to the same books", async () => {
    const client = await open(async (databaseClient, host) => {
      const world = await agentWithBooks(databaseClient, host);
      const other = await made(databaseClient, world.anna, { name: "Letters" });

      return { ...world, other };
    });

    const { here, home, web } = client;
    const earlier = await signedIn(client);
    const replies: { path: string; status: number }[] = [];
    let replacing: Promise<string | null> | undefined;

    const printed = await cli.asym(home, REPORT, {
      web: async (address, init) => {
        replacing ??= signedIn({
          ...client,
          here: { ...here, world: { ...here.world, agent: here.world.other } },
        });
        await replacing;
        const response = await web(address, init);
        replies.push({
          path: new URL(address).pathname,
          status: response.status,
        });

        return response;
      },
    });

    const replacement = await replacing;
    assert(replacement);
    await expect(endOf(earlier)).resolves.toMatchObject({
      end_cause: "client",
    });
    expect(replies).toEqual([{ path: "/api/mcp", status: 401 }]);
    expect(printed).toMatchObject({ exit: 10, out: "" });
    expect(cli.problemIn(printed.err).code).toBe("connection_replaced");
    await expect(
      one(
        db,
        "SELECT service_account_id, end_cause FROM authz.agent_connections WHERE id = $1",
        [replacement],
      ),
    ).resolves.toMatchObject({
      service_account_id: here.world.other.id,
      end_cause: null,
    });
    await expect(cli.asym(home, REPORT, { web })).resolves.toMatchObject({
      exit: 0,
      err: "",
    });
  }, 60_000);

  it("ends the earlier connection when the person signs in again, and says so when a person disconnects it", async () => {
    const client = await open(agentWithBooks);
    const { here, home, web } = client;
    const earlier = await signedIn(client);
    const connection = await signedIn(client);
    await expect(endOf(earlier)).resolves.toMatchObject({
      end_cause: "client",
    });

    const ended = await here.core.end(
      asAnna(here, "connections/end", { connectionId: connection }),
    );

    expect(ended.status).toBe(200);
    const refused = await cli.asym(home, "accounting report read", { web });
    expect(refused).toMatchObject({ exit: 10, out: "" });
    expect(cli.problemIn(refused.err)).toMatchObject({ code: "not_connected" });
  }, 60_000);
});
