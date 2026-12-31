import { randomBytes, randomUUID } from "node:crypto";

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

import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import { endAssignment } from "../issue-3581/assignment-legal-entities-harness";
import {
  LENDABLE,
  administrators,
  agentRow,
  inSession,
  made,
  nextTransaction,
  setRights,
  staleSession,
  stopAgent,
  stoppedBy,
} from "./agent-commands-harness";
import {
  LIVE_CONNECTION,
  NO_REQUEST,
  STATE,
  allow,
  answerOf,
  ask,
  asking,
  auditsOf,
  connected,
  disconnect,
  endOf,
  endProgram,
  endedBy,
  hint,
  listConnections,
  nameProgram,
  named,
  permitted,
  redeem,
  refuse,
  signIn,
  stopAll,
} from "./agent-consent-harness";
import type { Asking, Permission, Question } from "./agent-consent-harness";
import {
  CHALLENGE,
  CLIENT,
  REDIRECT,
  REFRESH,
  call,
  credential,
  issued,
  pair,
} from "./agent-exchange-harness";
import {
  claimName,
  entityOf,
  refusals,
  refusedWith,
  request as readAsAgent,
  websiteOf,
} from "./agent-proof-harness";
import {
  consentBackward,
  consentForward,
  offerToAgents,
  one,
} from "./nhi-harness";

const CRM = "admin.crm.manage";

const OTHER_CLIENT = "https://other.example/metadata";

const OVER = hint("55000", "AGENT_REQUEST_OVER");

const NOT_USABLE = hint("55000", "AGENT_RIGHT_NOT_USABLE");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const requestRow = async (db: Client, id: string) => {
  await role(db, null);

  return await one(
    db,
    `SELECT request.*, extract(epoch FROM expires_at - created_at)::int AS open_for,
            code_expires_at - decided_at = interval '60 seconds' AS lasts_one_minute
       FROM authz.agent_authorization_requests AS request WHERE id = $1`,
    [id],
  );
};

const change = async (db: Client, sql: string, values: unknown[]) => {
  await nextTransaction(db);
  await db.query(sql, values);
};

const passOver = (db: Client, id: string) =>
  change(
    db,
    "UPDATE authz.agent_authorization_requests SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
    [id],
  );

const serve = (db: Client, w: Asking, host: string | null) =>
  change(db, "UPDATE public.sites SET primary_domain = $2 WHERE id = $1", [
    w.website.site,
    host,
  ]);

describe.skipIf(!ADMIN_URL)("AL-2898: a person and a program", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  describe("a program asks", () => {
    it("keeps the question for 15 minutes and answers what the page needs", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = randomUUID();

        await expect(
          ask(db, w, w.person, { id, capabilities: [LENDABLE, "funds.read"] }),
        ).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              r: {
                request_id: id,
                is_open: true,
                client_host: "client.example",
                client_name: null,
                capabilities_asked: [LENDABLE, "funds.read"],
                address: w.website.host,
                legal_entities: [{ id: w.north, name: "North" }],
              },
            },
          ],
        });
        await expect(requestRow(db, id)).resolves.toMatchObject({
          tenant_id: w.tenant,
          assignment_id: w.anna.assignment,
          session_id: w.person.session,
          client_id: CLIENT,
          redirect_uri: REDIRECT,
          client_state: STATE,
          code_challenge: CHALLENGE,
          decision: null,
          open_for: 900,
        });
      }));

    it("takes no ID that already made a connection, once clean-up has removed its request", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request: used } = await connected(db, w);
        const unused = await named(db, w);
        await change(
          db,
          "UPDATE authz.agent_authorization_requests SET expires_at = now() - interval '2 days' WHERE id = ANY ($1)",
          [[used, unused]],
        );
        await db.query(
          "UPDATE authz.agent_connections SET expires_at = now() - interval '91 days' WHERE id = $1",
          [used],
        );
        await db.query("SELECT public.trim_agent_credentials(10000)");

        const requests = async () => {
          await role(db, null);

          return await one(
            db,
            "SELECT count(*)::int AS total FROM authz.agent_authorization_requests WHERE tenant_id = $1",
            [w.tenant],
          );
        };

        await expect(requests()).resolves.toEqual({ total: 0 });
        await expect(ask(db, w, w.person, { id: used })).resolves.toMatchObject(
          NO_REQUEST,
        );
        await expect(requests()).resolves.toEqual({ total: 0 });
        await expect(
          ask(db, w, w.person, { id: unused }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("recognizes the built-in asym command line without a host name", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = randomUUID();
        const redirect = "http://127.0.0.1:49152/callback";

        const answer = await ask(db, w, w.person, {
          id,
          client: "asym",
          redirect,
        });

        expect(answerOf(answer)).toMatchObject({
          request_id: id,
          is_open: true,
          client_host: "asym",
        });
        await expect(requestRow(db, id)).resolves.toMatchObject({
          client_id: "asym",
          redirect_uri: redirect,
        });
      }));

    it("gives the same question the same answer after a reload, also when it is over", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = await named(db, w);
        const first = answerOf(await ask(db, w, w.person, { id }));
        expect(first).toMatchObject({
          is_open: true,
          client_name: "A program",
        });
        expect(answerOf(await ask(db, w, w.person, { id }))).toEqual(first);

        await passOver(db, id);
        expect(answerOf(await ask(db, w, w.person, { id }))).toMatchObject({
          is_open: false,
        });
        await expect(
          one(
            db,
            "SELECT count(*)::int AS total FROM authz.agent_authorization_requests WHERE tenant_id = $1",
            [w.tenant],
          ),
        ).resolves.toEqual({ total: 1 });
      }));

    it.each<[string, Question]>([
      ["program", { client: OTHER_CLIENT }],
      ["redirect", { redirect: "https://client.example/other" }],
      ["state", { state: null }],
      ["challenge", { challenge: `${"B".repeat(42)}A` }],
      ["rights", { capabilities: [LENDABLE] }],
    ])("refuses a used id with another %s", (_name, question) =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = await named(db, w);
        await expect(
          ask(db, w, w.person, { id, ...question }),
        ).resolves.toMatchObject(NO_REQUEST);
      }),
    );

    it("counts no right that the agent's owner doesn't hold, though every administrator holds the one there is", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { tenant } = w.anna;
        const care = await staff(db, { tenant }, "member_care");

        const rightsFor = ({ assignment }: { assignment: string }) =>
          one(
            db,
            "SELECT private.usable_agent_rights($1, $2, $3, NULL) AS rights",
            [tenant, w.agent.id, assignment],
          );

        await expect(rightsFor(w.anna)).resolves.toEqual({
          rights: [LENDABLE],
        });
        await expect(rightsFor(care)).resolves.toEqual({ rights: [] });
      }));

    it("keeps a question from another session, another administrator, the person's other team and another organization", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const other = await asking(db);
        const id = await named(db, w);
        const ben = await signIn(db, w.ben);
        const again = await signIn(db, w.anna);

        const { id: assignment } = await one(
          db,
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           VALUES ($1, $2, 'staff', 'hr', true) RETURNING id`,
          [w.anna.user, w.anna.tenant],
        );

        const before = await requestRow(db, id);

        for (const [world, who] of [
          [w, ben],
          [w, again],
          [w, { ...w.person, assignment: readText(assignment) }],
          [other, other.person],
        ] as const) {
          await expect(ask(db, world, who, { id })).resolves.toMatchObject(
            NO_REQUEST,
          );
          await expect(nameProgram(db, who, id)).resolves.toMatchObject(
            NO_REQUEST,
          );
          await expect(
            allow(db, world, who, { request: id }),
          ).resolves.toMatchObject(NO_REQUEST);
          await expect(refuse(db, who, id)).resolves.toMatchObject(NO_REQUEST);
        }

        await expect(requestRow(db, id)).resolves.toEqual(before);
      }));

    it.each<[string, Question, { code: string; hint?: string }]>([
      ["no id", { id: null }, { code: "22004" }],
      ["no program", { client: null }, { code: "22004" }],
      ["no redirect", { redirect: null }, { code: "22004" }],
      ["no challenge", { challenge: null }, { code: "22004" }],
      [
        "a program on another port, whose host nobody would see",
        { client: "https://client.example:8443/app.json" },
        { code: "22023" },
      ],
      [
        "a program without encryption",
        { client: "http://client.example/app.json" },
        { code: "22023" },
      ],
      ...[
        ["is longer than any name", `${"a.".repeat(126)}example`],
        ["has a part that is too long", `${"a".repeat(64)}.example`],
        ["has a space", "client .example"],
        ["has letters that only look alike", "\u0441lient.example"],
        ["has no dot", "asym"],
      ].map(([what, host]): [string, Question, { code: string }] => [
        `a program whose host ${what}`,
        { client: `https://${host}/app.json` },
        { code: "22023" },
      ]),
      [
        "more rights than anybody asks for",
        {
          capabilities: Array.from(
            { length: 30 },
            (_, n) => `a${n}.${"b".repeat(80)}`,
          ),
        },
        { code: "22023" },
      ],
      [
        "another address",
        { address: "elsewhere.example" },
        { code: "55000", hint: "AGENT_ADDRESS_CHANGED" },
      ],
      [
        "no address",
        { address: null },
        { code: "55000", hint: "AGENT_ADDRESS_CHANGED" },
      ],
    ])("refuses a question with %s", (_name, question, refusal) =>
      inTx(db, async () => {
        const w = await asking(db);
        await expect(ask(db, w, w.person, question)).resolves.toMatchObject({
          ok: false,
          ...refusal,
        });
      }),
    );

    it("refuses an organization without an address of its own", () =>
      inTx(db, async () => {
        const w = await asking(db);
        await change(
          db,
          "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
          [w.website.site],
        );
        await expect(ask(db, w, w.person)).resolves.toMatchObject(
          hint("55000", "AGENT_ADDRESS_CHANGED"),
        );
      }));

    it("takes 20 questions an hour from one assignment, and a reload is none", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = await named(db, w);
        await change(
          db,
          `INSERT INTO authz.agent_authorization_requests (id, tenant_id, assignment_id, session_id, client_id, redirect_uri, code_challenge, issued_for_host, host_generation, created_at, expires_at)
           SELECT gen_random_uuid(), tenant_id, assignment_id, session_id, client_id, redirect_uri, code_challenge, issued_for_host, host_generation, created_at, expires_at
             FROM authz.agent_authorization_requests, generate_series(1, 19) WHERE id = $1`,
          [id],
        );

        await expect(ask(db, w, w.person)).resolves.toMatchObject(
          hint("55000", "AGENT_REQUEST_LIMIT"),
        );
        await expect(ask(db, w, w.person, { id })).resolves.toMatchObject({
          ok: true,
        });
        await expect(
          ask(db, w, await signIn(db, w.ben)),
        ).resolves.toMatchObject({ ok: true });
        await change(
          db,
          "UPDATE authz.agent_authorization_requests SET created_at = clock_timestamp() - interval '61 minutes' WHERE id = $1",
          [id],
        );
        await expect(ask(db, w, w.person)).resolves.toMatchObject({ ok: true });
      }));

    it("is for an administrator with a session", () =>
      inTx(db, async () => {
        const w = await asking(db);

        const kim = await signIn(
          db,
          await staff(db, { tenant: w.tenant }, "finance"),
        );

        await expect(ask(db, w, kim)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        await expect(
          ask(db, w, { ...w.person, session: null }),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));
  });

  describe("Core reads who the program is", () => {
    it("keeps the name once", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = readText(answerOf(await ask(db, w, w.person)).request_id);

        const said = {
          request_id: id,
          client_host: "client.example",
          client_name: "First",
        };

        expect(answerOf(await nameProgram(db, w.person, id, "First"))).toEqual(
          said,
        );
        expect(answerOf(await nameProgram(db, w.person, id, "Second"))).toEqual(
          said,
        );
        await passOver(db, id);
        expect(answerOf(await nameProgram(db, w.person, id, "Third"))).toEqual(
          said,
        );
      }));

    it("keeps no name for a request that is over, and none that is empty or reorders the page", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const id = readText(answerOf(await ask(db, w, w.person)).request_id);

        await expect(
          nameProgram(db, w.person, id, null),
        ).resolves.toMatchObject({ ok: false, code: "22004" });
        await expect(
          nameProgram(db, w.person, id, "\u200B"),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
        await expect(
          nameProgram(db, w.person, id, "Good\u202Eevil"),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await passOver(db, id);
        await expect(nameProgram(db, w.person, id)).resolves.toMatchObject(
          OVER,
        );
      }));
  });

  describe("Allow", () => {
    it("lets the program collect one connection with what the page showed", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const request = await named(db, w);
        const code = randomBytes(32);
        const said = answerOf(await allow(db, w, w.person, { request, code }));
        expect(said).toMatchObject({
          request_id: request,
          redirect_uri: REDIRECT,
          state: STATE,
        });
        await expect(requestRow(db, request)).resolves.toMatchObject({
          decision: "allowed",
          service_account_id: w.agent.id,
          credential_epoch: "0",
          legal_entity_id: w.north,
          capabilities: [LENDABLE],
          code_digest: code,
          lasts_one_minute: true,
        });
        await expect(
          auditsOf(db, w.tenant, "agent_connection_allowed"),
        ).resolves.toEqual([
          {
            user_id: w.anna.user,
            resource_type: "service_account",
            resource_id: w.agent.id,
            details: {
              assignment_id: w.anna.assignment,
              connection_id: request,
              name: "Books",
              client_host: "client.example",
              client_name: "A program",
              legal_entity_id: w.north,
              capabilities: [LENDABLE],
              address: w.website.host,
            },
            acted_by_agent: null,
            token_id: null,
            human_owner_id: null,
          },
        ]);

        const tokens = { access: randomBytes(32), refresh: randomBytes(32) };
        await expect(
          redeem(db, w, { request, code, client: CLIENT, tokens }),
        ).resolves.toMatchObject(issued);
        await expect(
          readAsAgent(db, w, { digest: tokens.access }),
        ).resolves.toMatchObject({
          rows: [{ connection_id: request, legal_entity_id: w.north }],
        });
      }));

    it("wants the password of the last minutes before it looks at anything", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const stale = { ...w.anna, session: await staleSession(db, w.anna) };
        const request = await named(db, w, {}, stale);
        await expect(
          allow(db, w, stale, { request, agent: null }),
        ).resolves.toMatchObject(hint("42501", "FRESH_PROOF_REQUIRED"));
        await expect(requestRow(db, request)).resolves.toMatchObject({
          decision: null,
        });
        await expect(refuse(db, stale, request)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it.each<
      [
        string,
        (w: Asking, request: string) => Promise<Partial<Permission>>,
        { code: string; hint?: string },
      ]
    >([
      [
        "a request that is over",
        async (_w, request) => {
          await passOver(db, request);

          return {};
        },
        OVER,
      ],
      [
        "a request that was refused",
        async (w, request) => {
          answerOf(await refuse(db, w.person, request));

          return {};
        },
        OVER,
      ],
      [
        "a request that was allowed",
        async (w, request) => {
          answerOf(await allow(db, w, w.person, { request }));

          return {};
        },
        OVER,
      ],
      [
        "a program Core has not read",
        async (w) => ({
          request: readText(answerOf(await ask(db, w, w.person)).request_id),
        }),
        hint("55000", "AGENT_PROGRAM_UNREAD"),
      ],
      [
        "another administrator's agent",
        async (w) => ({
          agent: (await made(db, w.ben, { name: "Reports" })).id,
        }),
        hint("42501", "AGENT_NOT_YOURS"),
      ],
      [
        "a stopped agent",
        async (w) => {
          answerOf(await stopAgent(db, w.ben, w.agent.id));

          return {};
        },
        hint("55000", "AGENT_STOPPED"),
      ],
      [
        "an unknown agent",
        async () => ({ agent: randomUUID() }),
        { code: "P0002" },
      ],
      [
        "another organization's agent",
        async () => ({ agent: (await asking(db)).agent.id }),
        { code: "P0002" },
      ],
      [
        "an address that went and came back",
        async (w) => {
          const { site, host } = w.website;
          await change(
            db,
            "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
            [site],
          );
          await change(db, "DELETE FROM public.site_domains WHERE host = $1", [
            host,
          ]);
          await claimName(db, { tenant: w.tenant, site }, host);
          await change(
            db,
            "UPDATE public.sites SET primary_domain = $2 WHERE id = $1",
            [site, host],
          );

          return {};
        },
        hint("55000", "AGENT_ADDRESS_CHANGED"),
      ],
      [
        "an address that changed",
        async (w) => {
          const next = `b-${randomUUID()}.example`;
          await role(db, null);
          await claimName(db, { tenant: w.tenant, site: w.website.site }, next);
          await change(
            db,
            "UPDATE public.sites SET primary_domain = $2 WHERE id = $1",
            [w.website.site, next],
          );

          return {};
        },
        hint("55000", "AGENT_ADDRESS_CHANGED"),
      ],
      [
        "a Legal Entity nobody has",
        async () => ({ entity: randomUUID() }),
        hint("42501", "AGENT_ENTITY_NOT_HELD"),
      ],
      [
        "another organization's Legal Entity",
        async () => ({ entity: (await asking(db)).north }),
        hint("42501", "AGENT_ENTITY_NOT_HELD"),
      ],
      ["no rights at all", async () => ({ capabilities: [] }), NOT_USABLE],
      [
        "a right the agent was not given",
        async () => ({ capabilities: [LENDABLE, CRM] }),
        NOT_USABLE,
      ],
      ["no agent", async () => ({ agent: null }), { code: "22004" }],
      ["no Legal Entity", async () => ({ entity: null }), { code: "22004" }],
      [
        "no rights named",
        async () => ({ capabilities: null }),
        { code: "22004" },
      ],
      ["no code", async () => ({ code: null }), { code: "22004" }],
      [
        "a short digest",
        async () => ({ code: randomBytes(31) }),
        { code: "22004" },
      ],
    ])("refuses %s", (_name, prepare, refusal) =>
      inTx(db, async () => {
        const w = await asking(db);
        const request = await named(db, w);

        const permission: Permission = {
          request,
          ...(await prepare(w, request)),
        };

        const asked = permission.request ?? request;
        const before = await requestRow(db, asked);
        await expect(allow(db, w, w.person, permission)).resolves.toMatchObject(
          { ok: false, ...refusal },
        );
        await expect(requestRow(db, asked)).resolves.toEqual(before);
      }),
    );

    it("refuses a Legal Entity the person no longer works in", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const request = await named(db, w);
        const south = await entityOf(db, w.tenant, "South");
        await change(
          db,
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = clock_timestamp(), withdrawn_by = granted_by WHERE assignment_id = $1 AND scope = 'all_legal_entities'",
          [w.anna.assignment],
        );
        await expect(
          allow(db, w, w.person, { request, entity: south }),
        ).resolves.toMatchObject(hint("42501", "AGENT_ENTITY_NOT_HELD"));
      }));

    it("gives only what was asked for, given, held and open to agents, and exactly what the page showed", () =>
      inTx(db, async () => {
        const w = await asking(db);
        await offerToAgents(db, [LENDABLE, CRM]);

        const both = await made(db, w.anna, {
          name: "Both",
          capabilities: [LENDABLE, CRM],
        });

        const all = await named(db, w);
        await expect(
          allow(db, w, w.person, { request: all, agent: both.id }),
        ).resolves.toMatchObject(NOT_USABLE);
        await expect(
          allow(db, w, w.person, {
            request: all,
            agent: both.id,
            capabilities: [CRM, LENDABLE],
          }),
        ).resolves.toMatchObject({ ok: true });

        const some = await named(db, w, {
          capabilities: [LENDABLE, "unknown.right"],
        });

        await expect(
          allow(db, w, w.person, {
            request: some,
            agent: both.id,
            capabilities: [LENDABLE, CRM],
          }),
        ).resolves.toMatchObject(NOT_USABLE);
        await expect(
          allow(db, w, w.person, { request: some, agent: both.id }),
        ).resolves.toMatchObject({ ok: true });
        await expect(requestRow(db, some)).resolves.toMatchObject({
          capabilities: [LENDABLE],
        });

        const late = await named(db, w);
        await offerToAgents(db, [LENDABLE]);
        await expect(
          allow(db, w, w.person, {
            request: late,
            agent: both.id,
            capabilities: [LENDABLE, CRM],
          }),
        ).resolves.toMatchObject(NOT_USABLE);
      }));

    it("refuses a right whose own end has passed", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const request = await named(db, w);
        await change(
          db,
          "UPDATE authz.service_account_capability_grants SET expires_at = clock_timestamp() - interval '1 second' WHERE service_account_id = $1",
          [w.agent.id],
        );
        await expect(
          allow(db, w, w.person, { request }),
        ).resolves.toMatchObject(NOT_USABLE);
      }));

    it("counts live connections and open codes to 5 for each agent", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const first = await connected(db, w);

        for (let n = 0; n < 3; n += 1) {
          await connected(db, w);
        }

        const open = await permitted(db, w);
        const request = await named(db, w);
        await expect(
          allow(db, w, w.person, { request }),
        ).resolves.toMatchObject(hint("55000", "AGENT_CONNECTION_LIMIT"));
        const second = await made(db, w.anna, { name: "Second" });
        await expect(
          allow(db, w, w.person, {
            request: await named(db, w),
            agent: second.id,
          }),
        ).resolves.toMatchObject({ ok: true });

        await change(
          db,
          "UPDATE authz.agent_authorization_requests SET code_expires_at = clock_timestamp() WHERE id = $1",
          [open.request],
        );
        answerOf(await allow(db, w, w.person, { request }));
        const last = await named(db, w);
        await expect(
          allow(db, w, w.person, { request: last }),
        ).resolves.toMatchObject(hint("55000", "AGENT_CONNECTION_LIMIT"));
        answerOf(await disconnect(db, w.ben, first.request));
        await expect(
          allow(db, w, w.person, { request: last }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("counts only the codes for the web address the organization has now", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const next = `n-${randomUUID()}.example`;
        await role(db, null);
        await claimName(db, { tenant: w.tenant, site: w.website.site }, next);

        for (let n = 0; n < 5; n += 1) {
          await permitted(db, w);
        }

        await serve(db, w, next);
        const moved = { ...w, website: { ...w.website, host: next } };
        await expect(
          allow(db, w, w.person, { request: await named(db, moved) }),
        ).resolves.toMatchObject({ ok: true });
        await serve(db, w, w.website.host);
        await expect(
          allow(db, w, w.person, { request: await named(db, w) }),
        ).resolves.toMatchObject(hint("55000", "AGENT_CONNECTION_LIMIT"));
      }));

    it("counts no code from before the agent's credentials ended", () =>
      inTx(db, async () => {
        const w = await asking(db);

        for (let n = 0; n < 5; n += 1) {
          await permitted(db, w);
        }

        const request = await named(db, w);
        await expect(
          allow(db, w, w.person, { request }),
        ).resolves.toMatchObject(hint("55000", "AGENT_CONNECTION_LIMIT"));
        await change(
          db,
          "UPDATE authz.service_accounts SET credential_epoch = credential_epoch + 1 WHERE id = $1",
          [w.agent.id],
        );
        await expect(
          allow(db, w, w.person, { request }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("gives a program nothing when the agent stops before the code is used", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const given = await permitted(db, w);
        answerOf(await stopAgent(db, w.ben, w.agent.id));
        await expect(redeem(db, w, given)).resolves.toEqual(credential);
      }));
  });

  describe("Refuse", () => {
    it("ends the request and sends the browser back only to an address Core has checked", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const read = await named(db, w);

        const unread = readText(
          answerOf(await ask(db, w, w.person)).request_id,
        );

        const refuseBoth = async () => {
          expect(answerOf(await refuse(db, w.person, read))).toEqual({
            request_id: read,
            redirect_uri: REDIRECT,
            state: STATE,
          });
          expect(answerOf(await refuse(db, w.person, unread))).toEqual({
            request_id: unread,
            redirect_uri: null,
            state: null,
          });
        };

        await refuseBoth();
        await passOver(db, read);
        await passOver(db, unread);
        await refuseBoth();

        await expect(requestRow(db, read)).resolves.toMatchObject({
          decision: "refused",
          code_digest: null,
        });
      }));

    it("comes too late after Allow and after 15 minutes", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await permitted(db, w);
        await expect(refuse(db, w.person, request)).resolves.toMatchObject(
          OVER,
        );
        const old = await named(db, w);
        await passOver(db, old);
        await expect(refuse(db, w.person, old)).resolves.toMatchObject(OVER);
      }));
  });

  describe("ending", () => {
    it("lets another administrator end one connection, once", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request, tokens } = await connected(db, w);
        const other = await connected(db, w);
        const said = answerOf(await disconnect(db, w.ben, request));
        expect(said).toMatchObject({
          changed: true,
          connection_id: request,
          end_cause: "person",
        });
        expect(answerOf(await disconnect(db, w.anna, request))).toEqual({
          ...said,
          changed: false,
        });
        await expect(endOf(db, request)).resolves.toEqual(endedBy("person"));
        await expect(endOf(db, other.request)).resolves.toEqual(
          LIVE_CONNECTION,
        );
        await expect(
          readAsAgent(db, w, { digest: tokens.access }),
        ).resolves.toEqual(refusedWith("credential"));
        await expect(
          auditsOf(db, w.tenant, "agent_connection_ended"),
        ).resolves.toMatchObject([
          {
            user_id: w.ben.user,
            resource_id: w.agent.id,
            details: { connection_id: request, cause: "person" },
            acted_by_agent: null,
          },
        ]);
      }));

    it("says how a connection that is over ended, and writes nothing", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        answerOf(await stopAgent(db, w.ben, w.agent.id));
        expect(answerOf(await disconnect(db, w.ben, request))).toMatchObject({
          changed: false,
          end_cause: "agent_person",
        });
        await expect(
          auditsOf(db, w.tenant, "agent_connection_ended"),
        ).resolves.toEqual([]);
      }));

    it("finds no connection of another organization", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const other = await asking(db);
        const { request } = await connected(db, other);

        for (const id of [request, randomUUID(), null]) {
          await expect(disconnect(db, w.anna, id)).resolves.toMatchObject({
            ok: false,
            code: "P0002",
            message: "No connection with that id in this organization",
          });
        }

        await expect(endOf(db, request)).resolves.toEqual(LIVE_CONNECTION);
      }));

    it("ends everything of one program, its codes too, and nothing of another", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const other = await asking(db);
        const second = await made(db, w.anna, { name: "Second" });
        const first = await connected(db, w);
        const two = await connected(db, w, {}, { agent: second.id });
        const code = await permitted(db, w);
        const kept = await connected(db, w, { client: OTHER_CLIENT });
        const elsewhere = await connected(db, other);

        expect(answerOf(await endProgram(db, w.ben))).toEqual({
          connections: 2,
          codes: 1,
        });
        expect(answerOf(await endProgram(db, w.ben))).toEqual({
          connections: 0,
          codes: 0,
        });
        await expect(endOf(db, first.request)).resolves.toEqual(
          endedBy("person"),
        );
        await expect(endOf(db, two.request)).resolves.toEqual(
          endedBy("person"),
        );
        await expect(redeem(db, w, code)).resolves.toEqual(credential);
        await expect(endOf(db, kept.request)).resolves.toEqual(LIVE_CONNECTION);
        await expect(endOf(db, elsewhere.request)).resolves.toEqual(
          LIVE_CONNECTION,
        );
        await expect(
          auditsOf(db, w.tenant, "agent_program_ended"),
        ).resolves.toMatchObject([
          {
            user_id: w.ben.user,
            resource_type: "agent_program",
            resource_id: "client.example",
            details: { client_id: CLIENT, connections: 2, codes: 1 },
          },
        ]);
        await expect(endProgram(db, w.ben, null)).resolves.toMatchObject({
          ok: false,
          code: "22004",
        });
      }));

    it.each<[string, string, (w: Asking) => Promise<void>]>([
      [
        "somebody stopped its agent",
        "inactive",
        async (w) => {
          answerOf(await stopAgent(db, w.ben, w.agent.id));
        },
      ],
      [
        "the agent's owner has left",
        "owner_revoked",
        async (w) => {
          await endAssignment(db, w.ben, w.anna.assignment);
        },
      ],
    ])(
      "leaves a code alone that nobody can use because %s",
      (_name, cause, over) =>
        inTx(db, async () => {
          const w = await asking(db);
          const code = await permitted(db, w);
          await over(w);
          const before = await requestRow(db, code.request);
          expect(answerOf(await endProgram(db, w.ben))).toEqual({
            connections: 0,
            codes: 0,
          });
          await expect(requestRow(db, code.request)).resolves.toEqual(before);
          await expect(
            auditsOf(db, w.tenant, "agent_program_ended"),
          ).resolves.toEqual([]);
          await expect(redeem(db, w, code)).resolves.toEqual(credential);
          await expect(refusals(db, w.tenant)).resolves.toMatchObject([
            { details: { connection_id: code.request, cause } },
          ]);
        }),
    );

    it("ends a code for good while the organization's web address is away, and doesn't count it", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const code = await permitted(db, w);
        const kept = await permitted(db, w, { client: OTHER_CLIENT });
        await serve(db, w, null);

        for (let n = 0; n < 2; n += 1) {
          expect(answerOf(await endProgram(db, w.ben))).toEqual({
            connections: 0,
            codes: 0,
          });
        }

        await expect(
          auditsOf(db, w.tenant, "agent_program_ended"),
        ).resolves.toMatchObject([
          { details: { connections: 0, codes: 0, codes_of_lost_address: 1 } },
        ]);
        await serve(db, w, w.website.host);
        await expect(redeem(db, w, code)).resolves.toEqual(credential);
        await expect(redeem(db, w, kept)).resolves.toMatchObject(issued);
      }));

    it("stops agents in each restored organization before reopening, even when a later stop was lost", () =>
      inTx(db, async () => {
        const first = await asking(db);
        const other = await asking(db);
        const firstConnection = await connected(db, first);
        const otherConnection = await connected(db, other);
        const pending = await permitted(db, first);
        await db.query("SAVEPOINT restore_point");
        answerOf(await disconnect(db, first.ben, firstConnection.request));
        answerOf(await stopAgent(db, other.ben, other.agent.id));
        await expect(endOf(db, firstConnection.request)).resolves.toEqual(
          endedBy("person"),
        );
        await expect(agentRow(db, other.agent.id)).resolves.toEqual(
          stoppedBy("person"),
        );

        await db.query("ROLLBACK TO SAVEPOINT restore_point");
        await expect(endOf(db, firstConnection.request)).resolves.toEqual(
          LIVE_CONNECTION,
        );
        await expect(endOf(db, otherConnection.request)).resolves.toEqual(
          LIVE_CONNECTION,
        );

        for (const [world, connection] of [
          [first, firstConnection],
          [other, otherConnection],
        ] as const) {
          await expect(endOf(db, connection.request)).resolves.toEqual(
            LIVE_CONNECTION,
          );
          expect(
            answerOf(await stopAll(db, world.ben, "Restored backup")),
          ).toEqual({
            stopped: 1,
          });
          await expect(agentRow(db, world.agent.id)).resolves.toEqual(
            stoppedBy("person"),
          );
          expect(
            answerOf(await listConnections(db, world.ben, world.agent.id)),
          ).toMatchObject({
            connections: [
              { connection_id: connection.request, end_cause: "agent_person" },
            ],
          });
          expect(answerOf(await stopAll(db, world.ben))).toEqual({
            stopped: 0,
          });
        }

        await expect(redeem(db, first, pending)).resolves.toEqual(credential);
      }));

    it("stops every agent of the organization and lets administrators begin again", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const other = await asking(db);
        const second = await made(db, w.ben, { name: "Second" });
        const stopped = await made(db, w.ben, { name: "Stopped" });
        answerOf(await stopAgent(db, w.ben, stopped.id));
        const { tokens } = await connected(db, w);
        const code = await permitted(db, w);

        expect(answerOf(await stopAll(db, w.ben, "A lost laptop"))).toEqual({
          stopped: 2,
        });
        expect(answerOf(await stopAll(db, w.ben))).toEqual({ stopped: 0 });
        await expect(agentRow(db, w.agent.id)).resolves.toEqual(
          stoppedBy("person"),
        );
        await expect(agentRow(db, second.id)).resolves.toEqual(
          stoppedBy("person"),
        );
        await expect(agentRow(db, other.agent.id)).resolves.toMatchObject({
          is_active: true,
        });
        await expect(
          readAsAgent(db, w, { digest: tokens.access }),
        ).resolves.toEqual(refusedWith("credential"));
        await expect(redeem(db, w, code)).resolves.toEqual(credential);
        await expect(
          auditsOf(db, w.tenant, "agents_all_stopped"),
        ).resolves.toMatchObject([
          {
            user_id: w.ben.user,
            resource_type: "tenant",
            resource_id: w.tenant,
            details: { agents: 2 },
          },
        ]);
        await expect(
          auditsOf(db, w.tenant, "agent_stopped"),
        ).resolves.toHaveLength(3);
        await expect(made(db, w.anna)).resolves.toMatchObject({
          changed: true,
        });
      }));

    it("holds the reason for stopping every agent to 500 characters, also when there is none to stop", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const kim = await staff(db, { tenant: w.tenant }, "finance");
        const most = "x".repeat(500);

        const tooLong = {
          ok: false,
          code: "22023",
          message: "The reason is too long",
        };

        for (const stopped of [1, 0]) {
          await expect(stopAll(db, w.ben, `${most}x`)).resolves.toMatchObject(
            tooLong,
          );
          await expect(stopAll(db, kim, `${most}x`)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          expect(answerOf(await stopAll(db, w.ben, ` ${most}\n`))).toEqual({
            stopped,
          });
        }

        await expect(
          auditsOf(db, w.tenant, "agent_stopped"),
        ).resolves.toMatchObject([{ details: { reason: most } }]);
      }));

    it("needs an administrator and no fresh proof", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        const kim = await staff(db, { tenant: w.tenant }, "finance");
        const refused = { ok: false, code: "42501" };
        await expect(disconnect(db, kim, request)).resolves.toMatchObject(
          refused,
        );
        await expect(endProgram(db, kim)).resolves.toMatchObject(refused);
        await expect(stopAll(db, kim)).resolves.toMatchObject(refused);
        await expect(
          listConnections(db, kim, w.agent.id),
        ).resolves.toMatchObject(refused);

        const stale = await staleSession(db, w.ben);
        await expect(
          inSession(
            db,
            w.ben,
            stale,
            "SELECT public.end_agent_connection($1, $2) AS r",
            [w.tenant, request],
          ),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          inSession(
            db,
            w.ben,
            stale,
            "SELECT public.end_program_connections($1, $2) AS r",
            [w.tenant, CLIENT],
          ),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          inSession(
            db,
            w.ben,
            stale,
            "SELECT public.stop_all_agents($1, NULL) AS r",
            [w.tenant],
          ),
        ).resolves.toMatchObject({ ok: true });
      }));
  });

  describe("the list", () => {
    const shown = async (w: Asking) => {
      const { connections } = answerOf(
        await listConnections(db, w.ben, w.agent.id),
      );

      assert(Array.isArray(connections));

      return readRows(connections);
    };

    type Ends = { silent: number; stopped?: number; over: number };

    const onDay = async (
      w: Asking,
      connection: string,
      today: number,
      { silent, stopped, over }: Ends,
    ) => {
      const ago = (day: number) => (today - day) * 24;
      await change(
        db,
        `UPDATE authz.agent_connections
            SET created_at = now() - make_interval(hours => $2), expires_at = now() - make_interval(hours => $3)
          WHERE id = $1`,
        [connection, ago(0), ago(over)],
      );
      await db.query(
        "UPDATE authz.agent_tokens SET refresh_expires_at = now() - make_interval(hours => $2) WHERE connection_id = $1",
        [connection, ago(silent)],
      );

      if (stopped !== undefined) {
        await db.query(
          "UPDATE authz.service_accounts SET stopped_at = now() - make_interval(hours => $2) WHERE id = $1",
          [w.agent.id, ago(stopped)],
        );
      }
    };

    const daysBetween = (from: unknown, to: unknown) =>
      (Date.parse(readText(to)) - Date.parse(readText(from))) / 86_400_000;

    const stored = async (connection: string) => {
      await role(db, null);

      return await one(
        db,
        `SELECT connection.ctid::text AS version, to_jsonb(connection) AS connection,
                (SELECT count(*)::int FROM public.audit_logs AS log WHERE log.tenant_id = connection.tenant_id) AS audits
           FROM authz.agent_connections AS connection WHERE connection.id = $1`,
        [connection],
      );
    };

    it("shows live connections first and says what each may do", () =>
      inTx(db, async () => {
        const w = await asking(db);
        expect(answerOf(await listConnections(db, w.ben, w.agent.id))).toEqual({
          connections: [],
          has_more: false,
        });
        const live = await connected(db, w);
        const ended = await connected(db, w, { client: OTHER_CLIENT });
        await permitted(db, w);
        answerOf(await disconnect(db, w.ben, ended.request));

        const list = await shown(w);
        expect(list).toMatchObject([
          {
            connection_id: live.request,
            client_id: CLIENT,
            client_host: "client.example",
            client_name: "A program",
            legal_entity_id: w.north,
            legal_entity_name: "North",
            capabilities: [LENDABLE],
            ended_at: null,
            end_cause: null,
          },
          {
            connection_id: ended.request,
            client_host: "other.example",
            end_cause: "person",
          },
        ]);
        expect(Object.keys(readRow(list[0])).toSorted()).toEqual([
          "allowed_by_name",
          "capabilities",
          "client_host",
          "client_id",
          "client_name",
          "connected_at",
          "connection_id",
          "end_cause",
          "ended_at",
          "expires_at",
          "legal_entity_id",
          "legal_entity_name",
          "refreshed_at",
        ]);
        expect(readText(readRow(list[0]).refreshed_at)).not.toBe("");
      }));

    it.each<[number, boolean]>([
      [100, false],
      [101, true],
      [102, true],
    ])(
      "reports whether the 100-row limit omits any of %i eligible connections",
      (total, hasMore) =>
        inTx(db, async () => {
          const w = await asking(db);
          const live = await connected(db, w);
          const other = await made(db, w.anna, { name: "Other" });
          await connected(db, w, {}, { agent: other.id });
          await change(
            db,
            "UPDATE authz.agent_connections SET created_at = now() - interval '7 days', expires_at = now() + interval '83 days' WHERE id = $1",
            [live.request],
          );
          await change(
            db,
            `INSERT INTO authz.agent_connections
             (tenant_id, service_account_id, credential_epoch, legal_entity_id, capabilities,
              issued_for_host, host_generation, client_id, client_name, allowed_by_assignment_id,
              created_at, expires_at, ended_at, end_cause)
           SELECT tenant_id, service_account_id, credential_epoch, legal_entity_id, capabilities,
                  issued_for_host, host_generation, client_id, 'Ended ' || n, allowed_by_assignment_id,
                  now() - age - interval '1 minute', now() - age + interval '89 days', now() - age, 'person'
             FROM authz.agent_connections,
                  (SELECT n, n * interval '1 hour' AS age FROM generate_series(1, $2::int - 1) AS n
                   UNION ALL SELECT 0, interval '90 days') AS history
            WHERE id = $1`,
            [live.request, total],
          );

          const result = answerOf(await listConnections(db, w.ben, w.agent.id));
          expect(result.connections).toHaveLength(100);
          expect(result.connections).toMatchObject([
            { connection_id: live.request, end_cause: null },
            ...Array.from({ length: 99 }, (_, index) => ({
              client_name: `Ended ${index + 1}`,
            })),
          ]);
          expect(result.has_more).toBe(hasMore);
        }),
    );

    it("names the stop of the agent when that came before the connection's own end", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        answerOf(await stopAgent(db, w.ben, w.agent.id));
        const stopped = await shown(w);
        expect(stopped).toMatchObject([
          { connection_id: request, end_cause: "agent_person" },
        ]);

        const ends = (sign: "+" | "-") =>
          change(
            db,
            `UPDATE authz.agent_connections AS c SET expires_at = a.stopped_at ${sign} interval '1 millisecond'
               FROM authz.service_accounts AS a WHERE a.id = c.service_account_id AND c.id = $1`,
            [request],
          );

        await ends("+");
        await db.query("SELECT pg_sleep(0.01)");
        await expect(shown(w)).resolves.toMatchObject([
          {
            end_cause: "agent_person",
            ended_at: readRow(stopped[0]).ended_at,
          },
        ]);
        await ends("-");
        await expect(shown(w)).resolves.toMatchObject([
          { end_cause: "expired" },
        ]);
      }));

    it("names the long silence of the program when that came first", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);

        await change(
          db,
          "UPDATE authz.agent_tokens SET refresh_expires_at = clock_timestamp() WHERE connection_id = $1",
          [request],
        );

        const [silent] = await shown(w);
        expect(silent).toMatchObject({ end_cause: "idle" });
        answerOf(await stopAgent(db, w.ben, w.agent.id));
        await expect(shown(w)).resolves.toEqual([silent]);
        await change(
          db,
          "UPDATE authz.agent_connections SET expires_at = clock_timestamp() WHERE id = $1",
          [request],
        );
        await expect(shown(w)).resolves.toMatchObject([
          { end_cause: "idle", ended_at: readRow(silent).ended_at },
        ]);
      }));

    it.each<[string, Ends, string, number, number[]]>([
      ["a silence", { silent: 35, over: 90 }, "idle", 35, [41, 91]],
      [
        "a silence before the stop of the agent",
        { silent: 35, stopped: 40, over: 90 },
        "idle",
        35,
        [41, 91],
      ],
      [
        "a stop of the agent before the silence",
        { silent: 40, stopped: 35, over: 90 },
        "agent_person",
        35,
        [41, 91],
      ],
      [
        "a stop of the agent at the instant of the silence",
        { silent: 35, stopped: 35, over: 90 },
        "agent_person",
        35,
        [41, 91],
      ],
      [
        "the 90 days before a stop of the agent",
        { silent: 90, stopped: 95, over: 90 },
        "expired",
        90,
        [96],
      ],
      [
        "the 90 days at the instant of a stop and a silence",
        { silent: 90, stopped: 90, over: 90 },
        "expired",
        90,
        [91],
      ],
    ])(
      "names %s in the list and when somebody disconnects, and writes nothing",
      (_first, ends, cause, day, today) =>
        inTx(db, async () => {
          const w = await asking(db);
          const { request } = await connected(db, w);

          if (ends.stopped !== undefined) {
            answerOf(await stopAgent(db, w.ben, w.agent.id));
          }

          for (const now of today) {
            await onDay(w, request, now, ends);
            const before = await stored(request);
            const list = await shown(w);
            expect(list).toMatchObject([{ connection_id: request }]);
            const row = readRow(list[0]);
            expect(daysBetween(row.connected_at, row.ended_at)).toBe(day);
            expect(row.end_cause).toBe(cause);

            const said = {
              changed: false,
              connection_id: request,
              ended_at: row.ended_at,
              end_cause: cause,
            };

            for (const who of [w.ben, w.anna]) {
              expect(answerOf(await disconnect(db, who, request))).toEqual(
                said,
              );
            }

            await expect(shown(w)).resolves.toEqual(list);
            await expect(stored(request)).resolves.toEqual(before);
          }
        }),
    );

    it("says that 90 days are over when the program's silence ends at the same instant", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        await change(
          db,
          `WITH moment AS (SELECT clock_timestamp() AS at),
                tokens AS (UPDATE authz.agent_tokens SET refresh_expires_at = moment.at FROM moment WHERE connection_id = $1)
           UPDATE authz.agent_connections SET expires_at = moment.at FROM moment WHERE id = $1`,
          [request],
        );
        await expect(shown(w)).resolves.toMatchObject([
          { end_cause: "expired" },
        ]);
      }));

    it("takes no silence from a token the program has already renewed", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request, tokens } = await connected(db, w);
        const next = pair();
        await expect(
          call(db, REFRESH, [
            tokens.refresh,
            CLIENT,
            w.website.host,
            next.access,
            next.refresh,
          ]),
        ).resolves.toMatchObject(issued);
        await change(
          db,
          "UPDATE authz.agent_tokens SET refresh_expires_at = clock_timestamp() WHERE connection_id = $1 AND refresh_used_at IS NOT NULL",
          [request],
        );
        await expect(shown(w)).resolves.toMatchObject([{ end_cause: null }]);
        await change(
          db,
          "UPDATE authz.agent_connections SET expires_at = clock_timestamp() WHERE id = $1",
          [request],
        );
        await expect(shown(w)).resolves.toMatchObject([
          { end_cause: "expired" },
        ]);
      }));

    it("keeps the end a person made when the agent is stopped later", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        answerOf(await disconnect(db, w.ben, request));
        const ended = await shown(w);
        expect(ended).toMatchObject([{ end_cause: "person" }]);
        answerOf(await stopAgent(db, w.ben, w.agent.id));
        await expect(shown(w)).resolves.toEqual(ended);
      }));

    it("leaves out what ended more than 90 days ago", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);

        const endedAgo = (days: number) =>
          change(
            db,
            "UPDATE authz.agent_connections SET expires_at = now() - make_interval(days => $2) WHERE id = $1",
            [request, days],
          );

        await endedAgo(89);
        await expect(shown(w)).resolves.toMatchObject([
          { end_cause: "expired" },
        ]);
        await endedAgo(91);
        await expect(shown(w)).resolves.toEqual([]);
      }));

    it("knows no agent of another organization", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const other = await asking(db);
        await connected(db, other);
        await expect(
          listConnections(db, w.ben, other.agent.id),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
      }));
  });

  describe("the organization's web address", () => {
    const settled = async () => {
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");
    };

    it.each<[string, (w: Asking, connection: string) => Promise<void>]>([
      [
        "stops being active",
        (w) =>
          change(
            db,
            "UPDATE public.site_domains SET activation_proved_at = NULL WHERE host = $1",
            [w.website.host],
          ),
      ],
      [
        "gets another name",
        (w) => {
          const next = `r-${randomUUID()}.example`;

          return change(
            db,
            "WITH renamed AS (UPDATE public.site_domains SET host = $2 WHERE host = $1) UPDATE public.sites SET primary_domain = $2 WHERE primary_domain = $1",
            [w.website.host, next],
          );
        },
      ],
      [
        "serves the site no longer",
        async (w) => {
          await change(
            db,
            "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
            [w.website.site],
          );
        },
      ],
      [
        "is deleted, before the site changes",
        async (w, connection) => {
          await change(db, "DELETE FROM public.site_domains WHERE host = $1", [
            w.website.host,
          ]);
          await expect(endOf(db, connection)).resolves.toEqual(
            endedBy("address_lost"),
          );
          await change(
            db,
            "UPDATE public.sites SET primary_domain = NULL WHERE id = $1",
            [w.website.site],
          );
        },
      ],
      [
        "is given out anew under the same name",
        (w) =>
          change(
            db,
            "UPDATE public.site_domains SET generation = DEFAULT WHERE host = $1",
            [w.website.host],
          ),
      ],
      [
        "is no longer the main site's",
        (w) =>
          change(
            db,
            "UPDATE public.sites SET is_default = false WHERE id = $1",
            [w.website.site],
          ),
      ],
    ])("ends the connections made for it when it %s", (_name, lose) =>
      inTx(db, async () => {
        const w = await asking(db);
        const other = await asking(db);
        const { request, tokens } = await connected(db, w);
        const person = await connected(db, w);
        answerOf(await disconnect(db, w.ben, person.request));
        const kept = await connected(db, other);
        await role(db, null);
        await db.query("SELECT private.hold_agent_work($1)", [w.tenant]);
        await lose(w, request);
        await settled();

        await expect(endOf(db, request)).resolves.toEqual(
          endedBy("address_lost"),
        );
        await expect(endOf(db, person.request)).resolves.toEqual(
          endedBy("person"),
        );
        await expect(endOf(db, kept.request)).resolves.toEqual(LIVE_CONNECTION);
        await expect(
          readAsAgent(db, w, { digest: tokens.access }),
        ).resolves.toEqual(refusedWith("credential"));
        await nextTransaction(db);
        await expect(
          one(
            db,
            "SELECT count(*)::int AS total FROM public.audit_logs WHERE tenant_id = $1 AND action = 'agent_connection_ended' AND details->>'cause' = 'address_lost' AND details->>'connection_id' = $2",
            [w.tenant, request],
          ),
        ).resolves.toEqual({ total: 1 });
      }),
    );

    it("keeps them through every other change of the name and the site", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        const spare = `s-${randomUUID()}.example`;
        await role(db, null);
        await claimName(db, { tenant: w.tenant, site: w.website.site }, spare);
        await change(
          db,
          "UPDATE public.site_domains SET activation_proved_at = clock_timestamp(), surfaces = ARRAY['website','donor_account'] WHERE host = $1",
          [w.website.host],
        );
        await change(
          db,
          "UPDATE public.sites SET name = 'New name', primary_domain = primary_domain WHERE id = $1",
          [w.website.site],
        );
        await change(db, "DELETE FROM public.site_domains WHERE host = $1", [
          spare,
        ]);
        await expect(endOf(db, request)).resolves.toEqual(LIVE_CONNECTION);
      }));

    it("ends nothing when another organization gets its first address", () =>
      inTx(db, async () => {
        const w = await asking(db);
        const { request } = await connected(db, w);
        const { tenant } = await administrators(db);
        await websiteOf(db, tenant, `f-${randomUUID()}.example`);
        await expect(endOf(db, request)).resolves.toEqual(LIVE_CONNECTION);
      }));
  });

  it("keeps every row when it is taken back, and works again afterwards", () =>
    inTx(db, async () => {
      const w = await asking(db);
      const { request } = await connected(db, w);
      const open = await named(db, w);
      await role(db, null);
      await db.query(consentBackward());
      await expect(endOf(db, request)).resolves.toEqual(LIVE_CONNECTION);
      await expect(
        attempt(db, "SELECT public.stop_all_agents($1, NULL)", [w.tenant]),
      ).resolves.toMatchObject({ ok: false, code: "42883" });
      await expect(
        attempt(
          db,
          "UPDATE public.sites SET is_default = false WHERE id = $1",
          [w.website.site],
        ),
      ).resolves.toMatchObject({ ok: true });
      await db.query(
        "UPDATE public.sites SET is_default = true WHERE id = $1",
        [w.website.site],
      );
      await db.query(consentForward());
      await expect(
        allow(db, w, w.person, { request: open }),
      ).resolves.toMatchObject({ ok: true });
      expect(answerOf(await stopAll(db, w.ben))).toEqual({ stopped: 1 });
    }));

  it("shows the rights again after they grew between the page and the click", () =>
    inTx(db, async () => {
      const w = await asking(db);
      await offerToAgents(db, [LENDABLE, CRM]);
      const request = await named(db, w);
      answerOf(
        await setRights(db, w.anna, w.agent.id, {
          capabilities: [LENDABLE, CRM],
          version: w.agent.version,
        }),
      );
      await expect(allow(db, w, w.person, { request })).resolves.toMatchObject(
        NOT_USABLE,
      );
      await expect(requestRow(db, request)).resolves.toMatchObject({
        decision: null,
      });
    }));
});
