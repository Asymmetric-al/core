import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { Client as Database } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { adding, missionary } from "../issue-1133/people-harness";
import {
  assignmentFor,
  committed,
  setting,
  source,
} from "../issue-1144/support-sources-harness";
import {
  faultsOf,
  proofOf,
  publish as saveView,
} from "../issue-1153/support-publication-harness";
import { reviewerFor, setZone } from "../issue-1184/expense-program-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { revoke, suspend } from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  nameReviewer,
  savePerson,
  withdrawAccess,
} from "./support-roles-harness";
import { ALL_ON, choosing, saveUpdates } from "./support-updates-harness";

type Notice = {
  tenant: string;
  login: string;
  support: string;
  event: string;
  channel: string;
};

const LONG_AGO = "'2000-01-01'";

const STARTS = {
  account: (
    when: string,
  ) => `CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
      RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT (${when})::timestamptz, 'UTC'::text $$`,
  offer: (
    when: string,
  ) => `CREATE OR REPLACE FUNCTION private.field_support_notice_offered_since(
      p_kind text, p_channel text)
      RETURNS timestamptz LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT (${when})::timestamptz $$`,
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1139 whether a waiting notice may still go out, asked in the transaction that releases it",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function run(sql: string) {
      await role(db, null);
      await db.query(sql);
    }

    const flush = async () =>
      await run("SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED");

    async function objectionTo(notice: Notice, session: Database = db) {
      await role(session, null);

      return readRow(
        (
          await session.query(
            "SELECT private.field_support_notice_objection($1, $2, $3, $4, $5) AS objection",
            [
              notice.tenant,
              notice.login,
              notice.support,
              notice.event,
              notice.channel,
            ],
          )
        ).rows[0],
      ).objection;
    }

    function fakeQueue() {
      const sent: Notice[] = [];

      return {
        sent,
        async fire(notice: Notice, session?: Database) {
          const objection = await objectionTo(notice, session);

          if (objection === null) {
            sent.push(notice);
          }

          return objection;
        },
      };
    }

    const notMissionary = async (
      session: Database,
      { assignment }: { assignment: string },
    ) =>
      await session.query(
        "UPDATE authz.memberships SET role = 'donor' WHERE id = $1",
        [assignment],
      );

    async function world() {
      const { A, B, admin } = await kit.world();
      const finance = await staff(db, A, "finance");
      await role(db, null);
      await db.query(
        `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
         VALUES ($1, $2, 'legal_entity', $3)`,
        [A.tenant, finance.assignment, A.entity],
      );

      const org = { ...A, finance };
      const x = await assignmentFor(db, org, "Field work");
      const y = await assignmentFor(db, org, "Clean water", false);
      const reader = await missionary(db, org);
      const { service } = fieldAccountsFor(db, finance);

      for (const [id, target] of [
        [x, source("missionary", reader.worker)],
        [y, source("fund", A.fund)],
      ] as const) {
        await expect(
          service.setSupportSources(setting(A.entity, id, [target])),
        ).resolves.toMatchObject({ outcome: "applied" });
      }

      await kit.directCorrections(admin);

      const publish = async (profile = "activity_only") => {
        await saveView(db, finance, A.entity, profile);
      };

      const eventOf = async (gift: string, kind: string) => {
        await flush();

        return readRowId(
          (
            await db.query(
              `SELECT id FROM private.field_account_occurrences
                WHERE posted_gift_id = $1 AND kind = $2 ORDER BY recorded_at DESC LIMIT 1`,
              [gift, kind],
            )
          ).rows[0],
        );
      };

      const give = async (worker = reader.worker) => {
        const staged = await kit.stage(A, admin, {
          lines: [{ amount: 10_000, missionary: worker }],
        });

        const gift = (await kit.approve(staged)).posted_gift_id;

        return { staged, gift, event: await eventOf(gift, "gift") };
      };

      const refund = async ({
        staged,
        gift,
      }: Awaited<ReturnType<typeof give>>) => {
        await role(db, null);
        await kit.event(staged, "refund", "succeeded", 2500);

        return await eventOf(gift, "gift_reversal");
      };

      const move = async (gift: string) => {
        await role(db, null);

        const lineId = readRowId(
          (
            await db.query(
              "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1",
              [gift],
            )
          ).rows[0],
        );

        await kit.correct(admin, gift, "fund_correction", {
          lineId,
          fundId: A.fund,
        });

        return await eventOf(gift, "gift_moved");
      };

      const notice = (
        event: string,
        changes: Partial<Notice> = {},
      ): Notice => ({
        tenant: A.tenant,
        login: reader.assignment,
        support: x,
        event,
        channel: "in_app",
        ...changes,
      });

      return { A, B, org, x, y, reader, publish, give, refund, move, notice };
    }

    async function liveWorld() {
      const made = await world();
      await run(STARTS.account(LONG_AGO));
      await run(STARTS.offer(LONG_AGO));
      await made.publish();
      await savePerson(
        db,
        made.org.finance,
        adding(made.x, made.reader.worker),
      );

      return made;
    }

    type World = Awaited<ReturnType<typeof liveWorld>>;

    const pageShows = async ({ reader }: World) => {
      const own = await fieldAccountsFor(
        db,
        reader,
      ).service.listOwnSupportAccounts();

      return (
        own.outcome === "found" &&
        own.answer.state === "found" &&
        own.answer.accounts.some(
          (account) =>
            account.status === "published" && account.activity.length > 0,
        )
      );
    };

    it("has no objection to a gift or a reversal, in the app or by email, for a login that could see it all along", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const gift = await made.give();
        const reversal = await made.refund(gift);
        const queue = fakeQueue();

        for (const event of [gift.event, reversal]) {
          for (const channel of ["in_app", "email"]) {
            await expect(
              queue.fire(made.notice(event, { channel })),
            ).resolves.toBeNull();
          }
        }

        expect(queue.sent).toHaveLength(4);
        await expect(pageShows(made)).resolves.toBe(true);
      });
    });

    it("refuses every notice today, because Core offers none, and never catches up on what happened before the first day", async () => {
      await inTx(db, async () => {
        const made = await world();
        await run(STARTS.account(LONG_AGO));
        await made.publish();
        await savePerson(
          db,
          made.org.finance,
          adding(made.x, made.reader.worker),
        );
        const early = await made.give();

        for (const channel of ["in_app", "email"]) {
          await expect(
            objectionTo(made.notice(early.event, { channel })),
          ).resolves.toBe("not_offered");
        }

        const firstDay = readText(
          readRow(
            (await db.query("SELECT clock_timestamp()::text AS at")).rows[0],
          ).at,
        );

        await run(STARTS.offer(`'${firstDay}'`));

        await expect(objectionTo(made.notice(early.event))).resolves.toBe(
          "not_offered",
        );
        const later = await made.give();
        await expect(objectionTo(made.notice(later.event))).resolves.toBeNull();
      });
    });

    it.each<[string, string, (made: World) => Promise<void>]>([
      [
        "access is withdrawn",
        "no_access",
        async ({ org, x, reader }) => {
          await withdrawAccess(db, org.finance, x, reader);
        },
      ],
      [
        "the login ends",
        "no_access",
        async ({ reader }) => {
          await role(db, null);
          await revoke(db, reader);
        },
      ],
      [
        "the login ends and is live again",
        "no_access",
        async ({ reader }) => {
          await role(db, null);
          await revoke(db, reader);
          await db.query(
            "UPDATE authz.memberships SET is_active = true, revoked_at = NULL WHERE id = $1",
            [reader.assignment],
          );
        },
      ],
      [
        "the login is no longer a missionary's",
        "no_access",
        async ({ reader }) => {
          await role(db, null);
          await notMissionary(db, reader);
        },
      ],
      [
        "the login is no longer a missionary's, although its access was left on record",
        "no_access",
        async ({ reader }) => {
          await role(db, null);
          await notMissionary(db, reader);
          await db.query(
            "UPDATE authz.assignment_support_grants SET withdrawn_at = NULL, withdrawn_by = NULL WHERE membership_id = $1",
            [reader.assignment],
          );
        },
      ],
      [
        "access is withdrawn and given again",
        "access_is_newer",
        async ({ org, x, reader }) => {
          await withdrawAccess(db, org.finance, x, reader);
          await savePerson(
            db,
            org.finance,
            adding(x, reader.worker, { associate: false }),
          );
        },
      ],
      [
        "these updates are turned off",
        "updates_off",
        async ({ org, x, reader }) => {
          await saveUpdates(
            db,
            org.finance,
            choosing(x, reader.assignment, {
              updates: { ...ALL_ON, gift: { inApp: false, email: true } },
            }),
          );
        },
      ],
      [
        "these updates are turned off and on again",
        "updates_off",
        async ({ org, x, reader }) => {
          await saveUpdates(db, org.finance, choosing(x, reader.assignment));
          await saveUpdates(
            db,
            org.finance,
            choosing(x, reader.assignment, {
              updates: ALL_ON,
              expectedVersion: 1,
            }),
          );
        },
      ],
      [
        "the organization is suspended",
        "organization_not_active",
        async ({ A }) => {
          await role(db, null);
          await suspend(db, A.tenant);
        },
      ],
      [
        "missionaries no longer see the account",
        "not_published",
        async ({ publish }) => {
          await publish("hidden");
        },
      ],
      [
        "the account was hidden and is shown again",
        "not_published",
        async ({ publish }) => {
          await publish("hidden");
          await publish("balance_and_activity");
        },
      ],
      [
        "the account was hidden twice and is shown again",
        "not_published",
        async ({ publish }) => {
          await publish("hidden");
          await publish("activity_only");
          await publish("hidden");
          await publish("activity_only");
        },
      ],
    ])(
      "holds back a waiting notice once %s: %s",
      async (_, objection, change) => {
        await inTx(db, async () => {
          const made = await liveWorld();
          const queue = fakeQueue();
          const waiting = made.notice((await made.give()).event);
          await expect(objectionTo(waiting)).resolves.toBeNull();

          await change(made);

          await expect(queue.fire(waiting)).resolves.toBe(objection);
          expect(queue.sent).toEqual([]);
        });
      },
    );

    it("lets the next gift through once access is given again or updates are back on, and still not the old one", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const old = made.notice((await made.give()).event);
        await withdrawAccess(db, made.org.finance, made.x, made.reader);
        await savePerson(
          db,
          made.org.finance,
          adding(made.x, made.reader.worker, { associate: false }),
        );
        const between = made.notice((await made.give()).event);
        await expect(objectionTo(between)).resolves.toBeNull();
        await saveUpdates(
          db,
          made.org.finance,
          choosing(made.x, made.reader.assignment),
        );
        await saveUpdates(
          db,
          made.org.finance,
          choosing(made.x, made.reader.assignment, {
            updates: ALL_ON,
            expectedVersion: 1,
          }),
        );
        const next = made.notice((await made.give()).event);

        await expect(objectionTo(old)).resolves.toBe("access_is_newer");
        await expect(objectionTo(between)).resolves.toBe("updates_off");
        await expect(objectionTo(next)).resolves.toBeNull();
      });
    });

    it("lets a notice go out after a change between two views that both show the account, or in another legal entity", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const branch = await addEntity(db, made.A.tenant);
        await grantAllEntities(db, made.org.finance);
        const waiting = made.notice((await made.give()).event);

        await made.publish("balance_and_activity");
        await made.publish("activity_only");
        await saveView(db, made.org.finance, branch, "hidden");

        await expect(objectionTo(waiting)).resolves.toBeNull();
      });
    });

    it("never catches up on a gift from the time the account was hidden, and lets the next one through once it is shown", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const before = made.notice((await made.give()).event);
        await made.publish("hidden");
        const during = made.notice((await made.give()).event);
        await expect(objectionTo(during)).resolves.toBe("not_published");
        await expect(pageShows(made)).resolves.toBe(false);

        await made.publish("activity_only");
        const after = made.notice((await made.give()).event);

        for (const old of [before, during]) {
          await expect(objectionTo(old)).resolves.toBe("not_published");
        }

        await expect(objectionTo(after)).resolves.toBeNull();
        await expect(pageShows(made)).resolves.toBe(true);
      });
    });

    it("turns off one kind on one channel alone", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        await saveUpdates(
          db,
          made.org.finance,
          choosing(made.x, made.reader.assignment, {
            updates: {
              gift: { inApp: true, email: false },
              giftReversal: { inApp: false, email: true },
            },
          }),
        );
        const gift = await made.give();
        const reversal = await made.refund(gift);

        const answers = [];

        for (const event of [gift.event, reversal]) {
          for (const channel of ["in_app", "email"]) {
            answers.push(await objectionTo(made.notice(event, { channel })));
          }
        }

        expect(answers).toEqual([null, "updates_off", "updates_off", null]);
      });
    });

    it("stays silent while missionaries can't see the account, and about what happened before they could", async () => {
      await inTx(db, async () => {
        const made = await world();
        await run(STARTS.account(LONG_AGO));
        await run(STARTS.offer(LONG_AGO));
        await savePerson(
          db,
          made.org.finance,
          adding(made.x, made.reader.worker),
        );
        const hidden = made.notice((await made.give()).event);
        await expect(objectionTo(hidden)).resolves.toBe("not_published");

        await made.publish();
        await expect(objectionTo(hidden)).resolves.toBe("not_published");
        const shown = made.notice((await made.give()).event);
        await expect(objectionTo(shown)).resolves.toBeNull();

        await run(STARTS.account("NULL"));
        await expect(objectionTo(shown)).resolves.toBe("not_started");
        await expect(pageShows(made)).resolves.toBe(false);
      });
    });

    it("tells nobody who only takes part, only reviews expenses, only has updates on record, or sees another account", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const { org, x, y } = made;
        await setZone(db, org.entity, "America/New_York");
        const reviewer = await reviewerFor(db, org);
        await nameReviewer(db, { ...org, reviewer });
        const spouse = await missionary(db, org);
        const teammate = await missionary(db, org);
        const former = await missionary(db, org);
        await savePerson(
          db,
          org.finance,
          adding(x, spouse.worker, { giveAccess: false }),
        );
        await savePerson(db, org.finance, adding(y, teammate.worker));
        await savePerson(db, org.finance, adding(x, former.worker));
        await saveUpdates(
          db,
          org.finance,
          choosing(x, former.assignment, { updates: ALL_ON }),
        );
        await withdrawAccess(db, org.finance, x, former);
        const { event } = await made.give();

        for (const who of [reviewer, spouse, former, teammate]) {
          await expect(
            objectionTo(made.notice(event, { login: who.assignment })),
          ).resolves.toBe("no_access");
        }

        await expect(
          objectionTo(
            made.notice(event, { login: teammate.assignment, support: y }),
          ),
        ).resolves.toBe("unknown_event");
      });
    });

    it("knows no event, login or account outside the ones it is asked about", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const { event } = await made.give();

        for (const [changes, objection] of [
          [{ event: randomUUID() }, "unknown_event"],
          [{ login: randomUUID() }, "no_access"],
          [{ support: randomUUID() }, "no_access"],
          [{ support: made.y }, "no_access"],
          [{ tenant: made.B.tenant }, "no_access"],
          [{ tenant: randomUUID() }, "organization_not_active"],
          [{ channel: "sms" }, "unknown_update"],
          [{ channel: "" }, "unknown_update"],
        ] as const) {
          await expect(objectionTo(made.notice(event, changes))).resolves.toBe(
            objection,
          );
        }
      });
    });

    it("has no update for an event of another kind, such as a gift that moved to another account", async () => {
      await inTx(db, async () => {
        const made = await liveWorld();
        const { gift } = await made.give();
        const moved = await made.move(gift);

        for (const support of [made.x, made.y]) {
          await savePerson(
            db,
            made.org.finance,
            adding(support, made.reader.worker, { associate: false }),
          );
        }

        await expect(objectionTo(made.notice(moved))).resolves.toBe(
          "unknown_update",
        );
        await expect(
          objectionTo(made.notice(moved, { support: made.y })),
        ).resolves.toBe("unknown_update");
      });
    });

    it("is closed to every role but its owner, so only code that Core's owner adds can ask", async () => {
      await inTx(db, async () => {
        for (const name of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, null);
          await role(db, name);
          await expect(
            attempt(
              db,
              "SELECT private.field_support_notice_objection(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'in_app')",
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }
      });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])(
      "refuses to answer in %s, where it could miss a choice another session just saved",
      async (level) => {
        await db.query(`BEGIN ISOLATION LEVEL ${level}`);

        try {
          await expect(
            attempt(
              db,
              "SELECT private.field_support_notice_objection(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'in_app')",
            ),
          ).resolves.toMatchObject({ ok: false, code: "25001" });
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    describe("two sessions at once", () => {
      const original = async (name: string) =>
        String(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef(p.oid) AS body FROM pg_proc AS p WHERE p.oid = $1::regproc",
                [name],
              )
            ).rows[0],
          ).body,
        );

      async function beginRelease(session: Database) {
        await session.query("BEGIN");
        await session.query(STARTS.account(LONG_AGO));
        await session.query(STARTS.offer(LONG_AGO));
      }

      async function withWaitingNotice(
        check: (
          made: World & { administrator: Awaited<ReturnType<typeof staff>> },
          waiting: Notice,
          sessions: { s1: Client; s2: Client },
        ) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);
        const users: string[] = [];
        const tenants: string[] = [];

        try {
          const { made, waiting } = await committed(db, async () => {
            const bodies = [
              await original("private.field_accounts_started_at"),
              await original("private.field_support_notice_offered_since"),
            ];

            const live = await liveWorld();
            const administrator = await staff(db, live.org, "admin");
            tenants.push(live.A.tenant, live.B.tenant);
            const { event } = await live.give();

            for (const body of bodies) {
              await run(body);
            }

            const { rows } = await db.query<{ user_id: string }>(
              "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
              [tenants],
            );

            users.push(...rows.map(({ user_id }) => user_id));

            return {
              made: { ...live, administrator },
              waiting: live.notice(event),
            };
          });

          await s1.query("BEGIN");
          await beginRelease(s2);
          await check(made, waiting, { s1, s2 });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
          await removeTenantsAndLogins(db, { tenants, users });
        }
      }

      const changes: [
        string,
        string,
        (
          made: World & { administrator: Awaited<ReturnType<typeof staff>> },
          session: Database,
        ) => Promise<void>,
      ][] = [
        [
          "access is withdrawn",
          "no_access",
          async ({ org, x, reader }, session) => {
            await withdrawAccess(session, org.finance, x, reader);
          },
        ],
        [
          "the login ends",
          "no_access",
          async ({ A, administrator, reader }, session) => {
            const left = await asCaller(
              session,
              administrator,
              "SELECT public.revoke_membership(p_tenant_id => $1, p_membership_id => $2, p_reason => 'Left') AS r",
              [A.tenant, reader.assignment],
            );

            expect(left).toMatchObject({ ok: true });
          },
        ],
        [
          "the login is no longer a missionary's",
          "no_access",
          async ({ reader }, session) => {
            await notMissionary(session, reader);
          },
        ],
        [
          "the organization is suspended",
          "organization_not_active",
          async ({ A }, session) => {
            await suspend(session, A.tenant);
          },
        ],
        [
          "these updates are turned off",
          "updates_off",
          async ({ org, x, reader }, session) => {
            await saveUpdates(
              session,
              org.finance,
              choosing(x, reader.assignment),
            );
          },
        ],
        [
          "finance hides the account",
          "not_published",
          async ({ org }, session) => {
            await saveView(session, org.finance, org.entity, "hidden");
          },
        ],
      ];

      it.each(changes)(
        "waits for a change under way and then holds the notice back when %s: %s",
        async (_, objection, change) => {
          await withWaitingNotice(async (made, waiting, { s1, s2 }) => {
            await change(made, s1);
            const pid = await pidOf(s2);
            const queue = fakeQueue();
            const firing = queue.fire(waiting, s2);
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            await expect(firing).resolves.toBe(objection);
            expect(queue.sent).toEqual([]);
          });
        },
      );

      it.each(changes)(
        "makes the change wait for a notice that is going out, and holds the next one back, when %s: %s",
        async (_, objection, change) => {
          await withWaitingNotice(async (made, waiting, { s1, s2 }) => {
            const queue = fakeQueue();
            await expect(queue.fire(waiting, s2)).resolves.toBeNull();
            const pid = await pidOf(s1);
            const changing = change(made, s1);
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s2, "ROLLBACK");
            await changing;
            await launch(s1, "COMMIT");
            expect(queue.sent).toEqual([waiting]);
            await beginRelease(s2);
            await expect(queue.fire(waiting, s2)).resolves.toBe(objection);
          });
        },
      );

      it("doesn't hold up a start that asks about the same view", async () => {
        await withWaitingNotice(async ({ org }, waiting, { s1, s2 }) => {
          const reviewed = readText((await proofOf(db, org)).proof_sha256);
          await expect(objectionTo(waiting, s2)).resolves.toBeNull();
          await s1.query("SET LOCAL lock_timeout = '2s'");
          await expect(faultsOf(s1, org, reviewed)).resolves.toEqual([]);
        });
      });
    });
  },
);
