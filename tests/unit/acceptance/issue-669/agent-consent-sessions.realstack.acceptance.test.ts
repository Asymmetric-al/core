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
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  LENDABLE,
  makeAgent,
  setRights,
  stopAgent,
} from "./agent-commands-harness";
import {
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
  named,
  permitted,
  redeem,
  refuse,
  stopAll,
} from "./agent-consent-harness";
import type { Asking } from "./agent-consent-harness";
import { credential, issued } from "./agent-exchange-harness";
import { refusedWith, request as readAsAgent } from "./agent-proof-harness";
import type { Work } from "./agent-queue-commands";
import { offerToAgents, one as readOne } from "./nhi-harness";

const CRM = "admin.crm.manage";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2898: people and programs at the same moment",
  () => {
    const open = () => new Client({ connectionString: ADMIN_URL });
    const admin = open();
    const left = open();
    const right = open();
    const late = open();
    const clients = [admin, left, right, late];
    let w: Asking;

    const committed = async <T>(work: Work<T>) => {
      await admin.query("BEGIN");
      const result = await work(admin);
      await admin.query("COMMIT");

      return result;
    };

    const begin = async (db: Client) => {
      await db.query("BEGIN");
      await db.query("SET LOCAL lock_timeout = '7s'");

      return await pidOf(db);
    };

    const waiting = async <T>(db: Client, work: Work<T>) => {
      const pid = await begin(db);
      const result = work(db);
      await expect(blockedBy(admin, pid)).resolves.toBe(true);

      return {
        finish: async () => {
          const answer = await result;
          await db.query("COMMIT");

          return answer;
        },
      };
    };

    const inOrder = async <A, B>(first: Work<A>, second: Work<B>) => {
      await begin(left);
      const one = await first(left);
      const other = await waiting(right, second);
      await left.query("COMMIT");

      return [one, await other.finish()] as const;
    };

    const holdRequests = (db: Client) =>
      db.query("SELECT private.share_agent_work($1)", [w.tenant]);

    const holdEntity = (db: Client) =>
      db.query("SELECT 1 FROM public.legal_entities WHERE id = $1 FOR UPDATE", [
        w.north,
      ]);

    const writeWaits = [
      ["the Legal Entity row", () => holdEntity(left)],
      [
        "a concurrent code digest",
        async (code: Buffer) =>
          await permitted(left, await asking(left), {}, { code }),
      ],
    ] as const;

    const expectUndecided = async (request: string) => {
      await expect(
        readOne(
          admin,
          "SELECT decision, decided_at, code_digest, code_expires_at FROM authz.agent_authorization_requests WHERE id = $1",
          [request],
        ),
      ).resolves.toEqual({
        decision: null,
        decided_at: null,
        code_digest: null,
        code_expires_at: null,
      });
      await expect(
        auditsOf(admin, w.tenant, "agent_connection_allowed"),
      ).resolves.toEqual([]);
    };

    beforeAll(async () => {
      await Promise.all(clients.map((db) => db.connect()));
    });

    beforeEach(async () => {
      w = await committed(asking);

      return async () => {
        await removeTenantsAndLogins(admin, {
          tenants: [w.tenant],
          users: [w.anna.user, w.ben.user],
        });
      };
    });

    afterEach(async () => {
      await Promise.all(clients.map((db) => db.query("ROLLBACK")));
    });

    afterAll(async () => {
      await Promise.all(clients.map((db) => db.end()));
    });

    it("gives the fifth place to one of two Allows", async () => {
      const [first, second] = await committed(async (db) => {
        for (let n = 0; n < 4; n += 1) {
          await connected(db, w);
        }

        return [await named(db, w), await named(db, w)] as const;
      });

      const [won, lost] = await inOrder(
        (db) => allow(db, w, w.person, { request: first }),
        (db) => allow(db, w, w.person, { request: second }),
      );

      expect(won).toMatchObject({ ok: true });
      expect(lost).toMatchObject(hint("55000", "AGENT_CONNECTION_LIMIT"));
    });

    it("counts a question that is being asked when the 20th place is taken", async () => {
      const id = await committed(async (db) => {
        const first = await named(db, w);
        await db.query("RESET ROLE");
        await db.query(
          `INSERT INTO authz.agent_authorization_requests (id, tenant_id, assignment_id, session_id, client_id, redirect_uri, code_challenge, issued_for_host, host_generation, created_at, expires_at)
           SELECT gen_random_uuid(), tenant_id, assignment_id, session_id, client_id, redirect_uri, code_challenge, issued_for_host, host_generation, created_at, expires_at
             FROM authz.agent_authorization_requests, generate_series(1, 18) WHERE id = $1`,
          [first],
        );

        return first;
      });

      const [won, lost] = await inOrder(
        (db) => ask(db, w, w.person),
        (db) => ask(db, w, w.person),
      );

      expect(won).toMatchObject({ ok: true });
      expect(lost).toMatchObject(hint("55000", "AGENT_REQUEST_LIMIT"));
      await expect(
        committed((db) => ask(db, w, w.person, { id })),
      ).resolves.toMatchObject({ ok: true });
    });

    it("takes one of two answers to the same request", async () => {
      const request = await committed((db) => named(db, w));

      const [allowed, refused] = await inOrder(
        (db) => allow(db, w, w.person, { request }),
        (db) => refuse(db, w.person, request),
      );

      expect(allowed).toMatchObject({ ok: true });
      expect(refused).toMatchObject(hint("55000", "AGENT_REQUEST_OVER"));

      const next = await committed((db) => named(db, w));

      const [first, second] = await inOrder(
        (db) => refuse(db, w.person, next),
        (db) => allow(db, w, w.person, { request: next }),
      );

      expect(first).toMatchObject({ ok: true });
      expect(second).toMatchObject(hint("55000", "AGENT_REQUEST_OVER"));
    });

    it.each([
      ["Allow", "the work queue", () => holdRequests(left)],
      ...writeWaits.map(([name, hold]) => ["Allow", name, hold] as const),
      [
        "Refuse",
        "the request row",
        (_code: Buffer, request: string) =>
          left.query(
            "SELECT 1 FROM authz.agent_authorization_requests WHERE id = $1 FOR UPDATE",
            [request],
          ),
      ],
    ] as const)(
      "leaves the request undecided when it expires while %s waits for %s",
      async (command, _name, hold) => {
        const request = await committed((db) => named(db, w));
        const code = Buffer.alloc(32, 7);
        await begin(left);
        await admin.query(
          "UPDATE authz.agent_authorization_requests SET expires_at = clock_timestamp() + interval '2 seconds' WHERE id = $1",
          [request],
        );
        await hold(code, request);

        const decision = await waiting(right, (db) =>
          command === "Allow"
            ? allow(db, w, w.person, { request, code })
            : refuse(db, w.person, request),
        );

        await expect(
          readOne(
            admin,
            "SELECT expires_at > clock_timestamp() AS open FROM authz.agent_authorization_requests WHERE id = $1",
            [request],
          ),
        ).resolves.toEqual({ open: true });
        await admin.query(
          "SELECT pg_sleep_until(expires_at) FROM authz.agent_authorization_requests WHERE id = $1",
          [request],
        );
        await left.query("ROLLBACK");

        await expect(decision.finish()).resolves.toMatchObject(
          hint("55000", "AGENT_REQUEST_OVER"),
        );
        await expectUndecided(request);
      },
    );

    it.each([
      ["the work queue", () => holdRequests(left)],
      [
        "the agent row",
        () =>
          left.query(
            "SELECT 1 FROM authz.service_accounts WHERE id = $1 FOR UPDATE",
            [w.agent.id],
          ),
      ],
      ...writeWaits,
    ] as const)(
      "leaves the request undecided when staff proof expires while Allow waits for %s",
      async (_name, hold) => {
        const request = await committed((db) => named(db, w));
        const code = Buffer.alloc(32, 7);

        const deadlines = () =>
          readOne(
            admin,
            `SELECT expires_at > clock_timestamp() AS open, proved_at + interval '10 minutes' > clock_timestamp() AS fresh
               FROM authz.agent_authorization_requests JOIN private.staff_session_proofs USING (session_id, tenant_id)
              WHERE id = $1`,
            [request],
          );

        await begin(left);
        await hold(code);
        await admin.query(
          "UPDATE private.staff_session_proofs SET proved_at = clock_timestamp() - interval '9 minutes 58 seconds' WHERE session_id = $1 AND tenant_id = $2",
          [w.person.session, w.tenant],
        );

        const decision = await waiting(right, (db) =>
          allow(db, w, w.person, { request, code }),
        );

        await expect(deadlines()).resolves.toEqual({ open: true, fresh: true });
        await admin.query(
          "SELECT pg_sleep_until(proved_at + interval '10 minutes') FROM private.staff_session_proofs WHERE session_id = $1 AND tenant_id = $2",
          [w.person.session, w.tenant],
        );
        await expect(deadlines()).resolves.toEqual({
          open: true,
          fresh: false,
        });
        await left.query("ROLLBACK");

        await expect(decision.finish()).resolves.toMatchObject(
          hint("42501", "FRESH_PROOF_REQUIRED"),
        );
        await expectUndecided(request);
      },
    );

    it("refuses a session ended in the queue before Allow waits for the Legal Entity", async () => {
      const request = await committed((db) => named(db, w));
      await begin(late);
      await holdEntity(late);

      const [, refused] = await inOrder(
        async (db) => {
          await holdRequests(db);
          await db.query(
            "UPDATE private.staff_sessions SET ended_at = clock_timestamp() WHERE session_id = $1",
            [w.person.session],
          );
        },
        (db) => allow(db, w, w.person, { request }),
      );

      await late.query("ROLLBACK");
      expect(refused).toMatchObject(hint("42501", "SESSION_EXPIRED"));
      await expectUndecided(request);
    });

    it.each(writeWaits)(
      "refuses a right that expires while Allow waits for %s",
      async (_name, hold) => {
        const request = await committed((db) => named(db, w));
        const code = Buffer.alloc(32, 7);
        await begin(left);
        await hold(code);
        await admin.query(
          "UPDATE authz.service_account_capability_grants SET expires_at = clock_timestamp() + interval '2 seconds' WHERE service_account_id = $1",
          [w.agent.id],
        );

        const decision = await waiting(right, (db) =>
          allow(db, w, w.person, { request, code }),
        );

        await expect(
          readOne(
            admin,
            "SELECT expires_at > clock_timestamp() AS usable FROM authz.service_account_capability_grants WHERE service_account_id = $1",
            [w.agent.id],
          ),
        ).resolves.toEqual({ usable: true });
        await admin.query(
          "SELECT pg_sleep_until(expires_at) FROM authz.service_account_capability_grants WHERE service_account_id = $1",
          [w.agent.id],
        );
        await left.query("ROLLBACK");

        await expect(decision.finish()).resolves.toMatchObject(
          hint("55000", "AGENT_RIGHT_NOT_USABLE"),
        );
        await expectUndecided(request);
      },
    );

    it.each(writeWaits)(
      "starts the code's minute after Allow finishes waiting for %s",
      async (_name, hold) => {
        const request = await committed((db) => named(db, w));
        const code = Buffer.alloc(32, 7);
        await begin(left);
        await hold(code);

        const decision = await waiting(right, (db) =>
          allow(db, w, w.person, { request, code }),
        );

        const { held } = await readOne(
          admin,
          "SELECT clock_timestamp()::text AS held",
        );

        await left.query("ROLLBACK");

        await expect(decision.finish()).resolves.toMatchObject({ ok: true });
        await expect(
          readOne(
            admin,
            `SELECT decided_at >= $2::timestamptz AS after_wait,
                    code_expires_at - decided_at = interval '60 seconds' AS full_minute
               FROM authz.agent_authorization_requests WHERE id = $1`,
            [request, held],
          ),
        ).resolves.toEqual({ after_wait: true, full_minute: true });
      },
    );

    it("counts a connection that is being made when Allow asks for the fifth place", async () => {
      const [code, request] = await committed(async (db) => {
        for (let n = 0; n < 4; n += 1) {
          await connected(db, w);
        }

        return [await permitted(db, w), await named(db, w)] as const;
      });

      const [made, refused] = await inOrder(
        (db) => redeem(db, w, code),
        (db) => allow(db, w, w.person, { request }),
      );

      expect(made).toMatchObject(issued);
      expect(refused).toMatchObject(hint("55000", "AGENT_CONNECTION_LIMIT"));
    });

    it("refuses an agent that somebody stops while Allow waits", async () => {
      const request = await committed((db) => named(db, w));

      const [, refused] = await inOrder(
        (db) => stopAgent(db, w.ben, w.agent.id),
        (db) => allow(db, w, w.person, { request }),
      );

      expect(refused).toMatchObject(hint("55000", "AGENT_STOPPED"));
    });

    it("stops an agent whose Allow came first, so its code gives nothing", async () => {
      const request = await committed((db) => named(db, w));
      const code = Buffer.alloc(32, 7);

      const [allowed, stopped] = await inOrder(
        (db) => allow(db, w, w.person, { request, code }),
        (db) => stopAgent(db, w.ben, w.agent.id),
      );

      expect(allowed).toMatchObject({ ok: true });
      expect(stopped).toMatchObject({ ok: true });

      await expect(
        committed((db) =>
          redeem(db, w, {
            request,
            code,
            client: "https://client.example/metadata",
            tokens: {
              access: Buffer.alloc(32, 8),
              refresh: Buffer.alloc(32, 9),
            },
          }),
        ),
      ).resolves.toEqual(credential);
    });

    it("refuses rights that grow while Allow waits", async () => {
      const request = await committed(async (db) => {
        await offerToAgents(db, [LENDABLE, CRM]);

        return await named(db, w);
      });

      try {
        const [grown, refused] = await inOrder(
          (db) =>
            setRights(db, w.anna, w.agent.id, {
              capabilities: [LENDABLE, CRM],
              version: w.agent.version,
            }),
          (db) => allow(db, w, w.person, { request }),
        );

        expect(grown).toMatchObject({ ok: true });
        expect(refused).toMatchObject(hint("55000", "AGENT_RIGHT_NOT_USABLE"));
      } finally {
        await committed((db) => offerToAgents(db, [LENDABLE]));
      }
    });

    it.each([
      [
        "Disconnect",
        (request: string): Work<unknown> =>
          (db) =>
            disconnect(db, w.ben, request),
      ],
      ["End a program", (): Work<unknown> => (db) => endProgram(db, w.ben)],
      ["Stop all", (): Work<unknown> => (db) => stopAll(db, w.ben)],
    ] as const)(
      "%s waits for the requests under way and goes before every later one",
      async (_name, end) => {
        const { request, tokens } = await committed((db) => connected(db, w));
        await begin(left);
        await holdRequests(left);
        const ending = await waiting(right, end(request));

        const read = await waiting(late, (db) =>
          readAsAgent(db, w, { digest: tokens.access }),
        );

        await left.query("COMMIT");
        await expect(ending.finish()).resolves.toMatchObject({ ok: true });
        await expect(read.finish()).resolves.toEqual(refusedWith("credential"));
      },
    );

    it("ends the connection a program is making", async () => {
      const code = await committed((db) => permitted(db, w));

      const [made, ended] = await inOrder(
        (db) => redeem(db, w, code),
        (db) => endProgram(db, w.ben),
      );

      expect(made).toMatchObject(issued);
      expect(answerOf(ended)).toEqual({ connections: 1, codes: 0 });
      await expect(endOf(admin, code.request)).resolves.toEqual(
        endedBy("person"),
      );
    });

    it("waits for a program that has just begun to use its code", async () => {
      const code = await committed((db) => permitted(db, w));

      const [, ended] = await inOrder(
        (db) =>
          db.query(
            "SELECT 1 FROM authz.agent_authorization_requests WHERE id = $1 FOR UPDATE",
            [code.request],
          ),
        (db) => endProgram(db, w.ben),
      );

      expect(answerOf(ended)).toEqual({ connections: 0, codes: 1 });
    });

    it("ends a code before the program can use it", async () => {
      const code = await committed((db) => permitted(db, w));

      const [ended, refused] = await inOrder(
        (db) => endProgram(db, w.ben),
        (db) => redeem(db, w, code),
      );

      expect(answerOf(ended)).toEqual({ connections: 0, codes: 1 });
      expect(refused).toEqual(credential);
    });

    it("ends the code of an Allow that finished while it waited, and of none that comes later", async () => {
      const [first, second] = await committed(
        async (db) => [await named(db, w), await named(db, w)] as const,
      );

      const [allowed, ended] = await inOrder(
        (db) => allow(db, w, w.person, { request: first }),
        (db) => endProgram(db, w.ben),
      );

      expect(allowed).toMatchObject({ ok: true });
      expect(answerOf(ended)).toEqual({ connections: 0, codes: 1 });

      const [again, later] = await inOrder(
        (db) => endProgram(db, w.ben),
        (db) => allow(db, w, w.person, { request: second }),
      );

      expect(answerOf(again)).toEqual({ connections: 0, codes: 0 });
      expect(later).toMatchObject({ ok: true });
    });

    it("asks the person to press again when a new code is being used at that instant", async () => {
      const request = await committed((db) => named(db, w));
      await begin(left);
      await left.query("SELECT private.hold_agent_work($1)", [w.tenant]);
      const ending = await waiting(right, (db) => endProgram(db, w.ben));

      await committed((db) =>
        db.query(
          `UPDATE authz.agent_authorization_requests
              SET decision = 'allowed', decided_at = clock_timestamp(), service_account_id = $2, credential_epoch = 0,
                  legal_entity_id = $3, capabilities = $4, code_digest = $5, code_expires_at = clock_timestamp() + interval '60 seconds'
            WHERE id = $1`,
          [request, w.agent.id, w.north, [LENDABLE], Buffer.alloc(32, 5)],
        ),
      );
      await begin(late);
      await late.query(
        "SELECT 1 FROM authz.agent_authorization_requests WHERE id = $1 FOR UPDATE",
        [request],
      );
      await left.query("COMMIT");
      await expect(ending.finish()).resolves.toMatchObject({
        ok: false,
        code: "55P03",
      });
      await late.query("COMMIT");
      expect(answerOf(await committed((db) => endProgram(db, w.ben)))).toEqual({
        connections: 0,
        codes: 1,
      });
    });

    it("doesn't wait for a code of a stopped agent, even while the program tries it", async () => {
      const code = await committed((db) => permitted(db, w));
      answerOf(await committed((db) => stopAgent(db, w.ben, w.agent.id)));
      await begin(left);
      await left.query(
        "SELECT 1 FROM authz.agent_authorization_requests WHERE id = $1 FOR UPDATE",
        [code.request],
      );
      await begin(right);
      expect(answerOf(await endProgram(right, w.ben))).toEqual({
        connections: 0,
        codes: 0,
      });
      await right.query("COMMIT");
      await left.query("COMMIT");
    });

    it("refuses a reason that is too long before it takes a place in the queue", async () => {
      await begin(left);
      await holdRequests(left);
      await begin(right);
      await expect(
        stopAll(right, w.ben, "x".repeat(501)),
      ).resolves.toMatchObject({ ok: false, code: "22023" });
      await right.query("COMMIT");
      await left.query("COMMIT");
    });

    it("stops the agent somebody is making, and lets one begin after it", async () => {
      const [made, stopped] = await inOrder(
        (db) => makeAgent(db, w.ben, { name: "Reports" }),
        (db) => stopAll(db, w.ben),
      );

      expect(made).toMatchObject({ ok: true });
      expect(answerOf(stopped)).toEqual({ stopped: 2 });

      const [none, next] = await inOrder(
        (db) => stopAll(db, w.ben),
        (db) => makeAgent(db, w.ben),
      );

      expect(answerOf(none)).toEqual({ stopped: 0 });
      expect(next).toMatchObject({ ok: true });
    });
  },
);
