import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  activation,
  activateWith,
  addMissionary,
  assign,
} from "../issue-1055/fund-mapping-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, softClose } from "../issue-3702/accounting-periods-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import { copyWithTermsOwner, effectsKit } from "./accounting-effects-harness";
import type { Books } from "./accounting-effects-harness";
import {
  NOTHING,
  callReleases,
  release,
  releasing,
  reviewOf,
  storedReleases,
  withTwoReleaseSessions,
} from "./accounting-release-harness";

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const ONE_RELEASE = {
  releases: 1,
  gifts: 2,
  evidence: 1,
  intents: 2,
  audits: 1,
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1063: a release and a change at the same moment",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const commit = async (session: Client) => {
      await role(session, null);
      await session.query("COMMIT");
    };

    const CHANGES: [string, (session: Client, org: Books) => Promise<void>][] =
      [
        [
          "a mapping change",
          async (session, org) => {
            const ada = await addMissionary(session, org, "Ada");

            const args = await activation(session, org, [
              assign(ada, org.fund),
            ]);

            const { data } = await activateWith(session, org.finance, args);
            expect(data).toMatchObject(APPLIED);
          },
        ],
        [
          "a policy change",
          async (session, org) => {
            await confirmNativePolicy(session, org, {
              loans_between_funds: "none_allowed",
            });
          },
        ],
        [
          "a period closing",
          async (session, org) =>
            await softClose(session, org, month(-3), month(-2), month(-1)),
        ],
      ];

    it.each(CHANGES)("makes %s wait until the release is done", (_, act) =>
      withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
        const args = releasing(org, await reviewOf(s1, org));
        await commit(s1);
        await s1.query("BEGIN");
        await expect(release(s1, org, args)).resolves.toMatchObject(APPLIED);
        const waiting = act(s2, org);
        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await commit(s1);
        await waiting;
        await commit(s2);
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          ONE_RELEASE,
        );
      }),
    );

    it.each(CHANGES)(
      "makes the release wait for %s, and then asks for a new review",
      (_, act) =>
        withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
          const args = releasing(org, await reviewOf(s2, org));
          await commit(s2);
          await s2.query("BEGIN");
          await act(s1, org);
          const waiting = release(s2, org, args);
          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(waiting).resolves.toStrictEqual(STALE);
          await commit(s2);
          await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
            NOTHING,
          );
        }),
    );

    const GIVING: [
      string,
      (session: Client, org: Books, gift: string) => Promise<void>,
    ][] = [
      [
        "a refund",
        async (session, _, gift) => {
          await role(session, null);
          await session.query(
            `INSERT INTO public.posted_gift_entries
               (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
             SELECT tenant_id, posted_gift_id, id, legal_entity_id, currency, 'refund_reversal', -100, 're_' || id
               FROM public.posted_gift_lines WHERE posted_gift_id = $1`,
            [gift],
          );
        },
      ],
      [
        "a correction",
        async (session, org, gift) => {
          const kit = effectsKit(session);
          await kit.directCorrections(org.admin);
          await kit.correct(org.admin, gift, "amount_correction", {
            amountCents: 4000,
          });
        },
      ],
    ];

    it.each(GIVING)(
      "never makes %s of a gift in the set wait for the release",
      (_, act) =>
        withTwoReleaseSessions(db, copy.url, async ({ org, gifts, s1, s2 }) => {
          const args = releasing(org, await reviewOf(s1, org));
          await expect(release(s1, org, args)).resolves.toMatchObject(APPLIED);
          await role(s2, null);
          await s2.query("SET LOCAL lock_timeout = '2s'");
          await act(s2, org, gifts[0] ?? "");
          await commit(s2);
          await commit(s1);
          await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
            ONE_RELEASE,
          );
        }),
    );

    it.each(GIVING)(
      "notices %s that Giving records while the release waits",
      (_, act) =>
        withTwoReleaseSessions(
          db,
          copy.url,
          async ({ org, gifts, s1, s2, pid2 }) => {
            const args = releasing(org, await reviewOf(s2, org));
            await commit(s2);
            await s2.query("BEGIN");
            await s1.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
              [`accounting_mapping:${org.tenant}`],
            );
            const waiting = release(s2, org, args);
            await expect(blockedBy(db, pid2)).resolves.toBe(true);
            await db.query("BEGIN");
            await act(db, org, gifts[0] ?? "");
            await commit(db);
            await commit(s1);
            await expect(waiting).resolves.toStrictEqual(STALE);
            await commit(s2);
            await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
              NOTHING,
            );
          },
        ),
    );

    it.each(GIVING)(
      "rolls every gift back when %s lands in the middle of the release",
      (_, act) =>
        withTwoReleaseSessions(
          db,
          copy.url,
          async ({ org, gifts, s1, s2, pid2 }) => {
            const args = releasing(org, await reviewOf(s2, org));
            await commit(s2);
            await s2.query("BEGIN");
            const second = gifts[1] ?? "";
            await db.query(
              `CREATE FUNCTION private.fixture_pause() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
             BEGIN PERFORM pg_catalog.pg_advisory_xact_lock(1063); RETURN NEW; END $$`,
            );
            await db.query(
              "CREATE TRIGGER fixture_pause AFTER INSERT ON private.accounting_posting_intents FOR EACH ROW EXECUTE FUNCTION private.fixture_pause()",
            );

            try {
              await s1.query("SELECT pg_advisory_xact_lock(1063)");
              const waiting = release(s2, org, args);
              await expect(blockedBy(db, pid2)).resolves.toBe(true);
              await db.query("BEGIN");
              await act(db, org, second);
              await commit(db);
              await commit(s1);
              await expect(waiting).resolves.toStrictEqual(STALE);
              await commit(s2);
              await expect(
                storedReleases(db, org.tenant),
              ).resolves.toStrictEqual(NOTHING);
            } finally {
              await db.query(
                "DROP TRIGGER fixture_pause ON private.accounting_posting_intents",
              );
              await db.query("DROP FUNCTION private.fixture_pause()");
            }
          },
        ),
    );

    it("shows nothing to a person who lost the right while the review waited", () =>
      withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
        await s1.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('accounting_books:' || $1, 0))",
          [org.tenant],
        );

        const waiting = callReleases(
          s2,
          org.finance,
          "read_accounting_release_review",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_period_start: null,
            p_after_posted_gift_id: null,
          },
        );

        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.finance.assignment],
        );
        await commit(s1);
        await expect(waiting).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
      }));

    it("releases a shared gift once when two people release at the same moment", () =>
      withTwoReleaseSessions(
        db,
        copy.url,
        async ({ org, gifts, s1, s2, pid2 }) => {
          const review = await reviewOf(s1, org);
          await commit(s1);
          await s1.query("BEGIN");
          await expect(
            release(s1, org, releasing(org, review)),
          ).resolves.toMatchObject(APPLIED);

          const waiting = release(
            s2,
            org,
            releasing(org, review, { p_posted_gift_ids: gifts.slice(0, 1) }),
            org.admin,
          );

          await expect(blockedBy(db, pid2)).resolves.toBe(true);
          await commit(s1);
          await expect(waiting).resolves.toStrictEqual(STALE);
          await commit(s2);
          await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
            ONE_RELEASE,
          );
        },
      ));

    it("does one release for the same command sent twice at the same moment", () =>
      withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
        const args = releasing(org, await reviewOf(s1, org), {
          p_command_id: randomUUID(),
        });

        await commit(s1);
        await s1.query("BEGIN");
        const mine = await release(s1, org, args);
        expect(mine).toMatchObject(APPLIED);
        const waiting = release(s2, org, args);
        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await commit(s1);
        await expect(waiting).resolves.toStrictEqual({
          ...mine,
          outcome: "exact_replay",
        });
        await commit(s2);
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          ONE_RELEASE,
        );
      }));
  },
);
