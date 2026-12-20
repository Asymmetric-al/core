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
  ATTEMPT_SQL,
  IN_MIGRATE_JOB,
  SIGNED_IN_SQL,
  admitHosts,
  attempt,
  attemptArgs,
  attemptGift,
  begin,
  begun,
  blockedBy,
  configFor,
  donorOfDesignation,
  dualHost,
  feeFund,
  inTx,
  launch,
  person,
  pidOf,
  replica,
  role,
  said,
  seedTwoTenants,
  signedInRequest,
  signedInStep,
  twoSessions,
} from "./wp8a-rest2a-harness";
import type { Hosts, Side } from "./wp8a-rest2a-harness";
import { readInteger, readRow, readRowId, readRows } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const address = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

const CORE = "give.asymmetric.al";

type Actor = { user_id: string; email: string; email_confirmed: boolean };

const answerOf = (a: Awaited<ReturnType<typeof signedInStep>>) => {
  if (!a.ok) {
    throw new Error(`refused: ${a.code} ${a.message}`);
  }

  const { r } = readRow(a.rows[0]);

  return r === null ? null : readRow(r);
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 rest, PR 2b item zero 5 and 6: the limit of gift attempts and the config read told its surface (real stack)",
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

    async function secondSite(side: Side) {
      await role(db, null);

      const site = readRowId(
        (
          await db.query(
            "INSERT INTO public.sites (tenant_id, name) VALUES ($1, 'Second Site') RETURNING id",
            [side.tenant],
          )
        ).rows[0],
      );

      const host = `second-${randomUUID().slice(0, 8)}.give.example.test`;
      await db.query(
        `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, control_proved_at,
           attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at)
         VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
        [host, side.tenant, site],
      );

      return host;
    }

    async function paidGift(side: Side, hosts: Hosts, from: string) {
      const key = randomUUID();

      const admitted = await attemptGift(db, {
        host: hosts.site,
        address: from,
        key,
      });

      const gift = begun(
        await begin(db, {
          host: hosts.site,
          key,
          lines: [{ fund: side.fund, amount: 1000 }],
        }),
      );

      await replica(
        db,
        "UPDATE public.donations SET status = 'completed' WHERE id = $1",
        [gift.donation_id],
      );

      return admitted;
    }

    const attemptRows = async (tenant: string) => {
      await role(db, null);

      return readInteger(
        readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM private.intake_rate_attempts WHERE tenant_id = $1",
              [tenant],
            )
          ).rows[0],
        ).n,
      );
    };

    async function giver(side: Side): Promise<Actor> {
      const login = await person(db, side, { confirmed: true });

      return { user_id: login.user, email: login.email, email_confirmed: true };
    }

    const signedInAttempt = async (
      side: Side,
      actor: Actor,
      from: string,
      key: string = randomUUID(),
    ) =>
      answerOf(
        await signedInStep(
          db,
          {
            host: CORE,
            key,
            lines: [{ fund: side.fund, amount: 1000 }],
            actor,
          },
          "limit",
          { address: from },
        ),
      );

    const signedInConfig = async (
      side: Side,
      actor: Actor,
      sourceSite: string | null = null,
    ) =>
      answerOf(
        await signedInStep(
          db,
          {
            host: CORE,
            lines: [{ fund: side.fund, amount: 1000 }],
            actor,
            sourceSite,
          },
          "config",
          { targets: [{ fund_id: side.fund }] },
        ),
      );

    describe("the address bucket: the Site with the client address, rolling ten minutes", () => {
      it("35 paid gifts from one address on one Site all pass; then 30 unpaid pass and the 31st is refused with retryAfterSeconds; another Site from the same address passes", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          const from = address();

          for (let i = 0; i < 35; i += 1) {
            await expect(paidGift(fx.A, hosts, from)).resolves.toEqual({
              admitted: true,
              retry_after_seconds: null,
            });
          }

          for (let i = 0; i < 30; i += 1) {
            expect(
              (await attemptGift(db, { host: hosts.site, address: from }))
                .admitted,
            ).toBe(true);
          }

          const refused = await attemptGift(db, {
            host: hosts.site,
            address: from,
          });

          expect(refused.admitted).toBe(false);
          expect(refused).toMatchObject({ bucket: "address" });
          expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(1);
          expect(refused.retry_after_seconds).toBeLessThanOrEqual(600);
          const other = await secondSite(fx.A);
          await expect(
            attemptGift(db, { host: other, address: from }),
          ).resolves.toEqual({
            admitted: true,
            retry_after_seconds: null,
          });
        }));

      it("a replayed key that was admitted is free, also when the bucket is full; a key that began an intake is free", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          const from = address();
          const firstKey = randomUUID();
          expect(
            (
              await attemptGift(db, {
                host: hosts.site,
                address: from,
                key: firstKey,
              })
            ).admitted,
          ).toBe(true);

          for (let i = 0; i < 29; i += 1) {
            await attemptGift(db, { host: hosts.site, address: from });
          }

          expect(
            (await attemptGift(db, { host: hosts.site, address: from }))
              .admitted,
          ).toBe(false);
          const before = await attemptRows(fx.A.tenant);
          expect(
            (
              await attemptGift(db, {
                host: hosts.site,
                address: from,
                key: firstKey,
              })
            ).admitted,
          ).toBe(true);
          await expect(attemptRows(fx.A.tenant)).resolves.toBe(before);
        }));

      it("an unknown host, or a surface the host does not serve, is refused 42501 and writes nothing", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          const before = await attemptRows(fx.A.tenant);
          await role(db, "service_role");

          const unknown = await attempt(
            db,
            ATTEMPT_SQL,
            attemptArgs({
              host: "nowhere.give.example.test",
              address: address(),
            }),
          );

          const wrongSurface = await attempt(
            db,
            ATTEMPT_SQL,
            attemptArgs({
              host: hosts.site,
              surface: "donor_account",
              address: address(),
            }),
          );

          await role(db, null);
          expect(
            [unknown, wrongSurface].map(
              (a) => !a.ok && `${a.code} ${a.message}`,
            ),
          ).toEqual(["42501 host_not_admitted", "42501 host_not_admitted"]);
          await expect(attemptRows(fx.A.tenant)).resolves.toBe(before);
        }));

      it("no address and no key is stored: only their digests, and no API role can read the table", () =>
        inTx(db, async () => {
          const { hosts } = await world();
          const from = "203.0.113.77";
          const key = `key-${randomUUID()}`;
          await attemptGift(db, { host: hosts.site, address: from, key });
          await role(db, null);

          const raw = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.intake_rate_attempts AS a WHERE to_jsonb(a)::text LIKE $1 OR to_jsonb(a)::text LIKE $2",
                  [`%${from}%`, `%${key}%`],
                )
              ).rows[0],
            ).n,
          );

          expect(raw).toBe(0);

          const grants = (
            await db.query(
              `SELECT r FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r
                WHERE has_table_privilege(r, 'private.intake_rate_attempts', 'SELECT')
                   OR has_table_privilege(r, 'private.intake_rate_attempts', 'INSERT')`,
            )
          ).rows;

          expect(grants).toEqual([]);
        }));
    });

    it("only service_role may take an attempt or purge; a blank address is refused 22023 and writes nothing", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();
        await role(db, null);

        const privileges = (
          await db.query(
            `SELECT r, has_function_privilege(r, 'public.take_intake_attempt(text,text,text,text,uuid)', 'EXECUTE') AS attempt,
                    has_function_privilege(r, 'public.purge_intake_attempts()', 'EXECUTE') AS purge
               FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`,
          )
        ).rows;

        expect(privileges).toEqual([
          { r: "anon", attempt: false, purge: false },
          { r: "authenticated", attempt: false, purge: false },
          { r: "service_role", attempt: true, purge: true },
        ]);
        const before = await attemptRows(fx.A.tenant);
        await role(db, "service_role");

        const blank = await attempt(
          db,
          ATTEMPT_SQL,
          attemptArgs({ host: hosts.site, address: "  " }),
        );

        await role(db, null);
        expect(!blank.ok && `${blank.code} ${blank.message}`).toBe(
          "22023 rate_limit_address_required",
        );
        await expect(attemptRows(fx.A.tenant)).resolves.toBe(before);
      }));

    describe("the person bucket: a signed-in gift's user, rolling ten minutes (AL-2671 N5 part 2 PR 2: a signed-in attempt is taken on Core by its designation, in the organization's account bucket and the person's)", () => {
      it("a signed-in giver's 7th unpaid attempt across seven addresses is refused, while a guest from a fresh address passes", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          const actor = await giver(fx.A);
          const answers: unknown[] = [];

          for (let i = 0; i < 7; i += 1) {
            answers.push(
              (await signedInAttempt(fx.A, actor, `192.0.2.${10 + i}`))
                ?.admitted,
            );
          }

          expect(answers).toEqual([true, true, true, true, true, true, false]);
          await expect(
            signedInAttempt(fx.A, actor, "192.0.2.50"),
          ).resolves.toMatchObject({ admitted: false, bucket: "person" });
          expect(
            (await attemptGift(db, { host: hosts.site, address: "192.0.2.99" }))
              .admitted,
          ).toBe(true);
        }));

      it("a key a guest's address bucket alone holds is not free when it comes back signed in: a full person bucket refuses it 429, and keeps refusing", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          const actor = await giver(fx.A);

          for (let i = 0; i < 6; i += 1) {
            await signedInAttempt(fx.A, actor, `192.0.2.${120 + i}`);
          }

          const from = address();
          const key = randomUUID();
          await expect(
            attemptGift(db, { host: hosts.site, address: from, key }),
          ).resolves.toEqual({ admitted: true, retry_after_seconds: null });
          const before = await attemptRows(fx.A.tenant);

          for (let i = 0; i < 3; i += 1) {
            await expect(
              signedInAttempt(fx.A, actor, from, key),
            ).resolves.toMatchObject({ admitted: false, bucket: "person" });
          }

          await expect(attemptRows(fx.A.tenant)).resolves.toBe(before);
        }));
    });

    describe("a row older than the window", () => {
      it("is gone after one tick of the money schedule's purge, though its bucket is never called again", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          await attemptGift(db, { host: hosts.site, address: address() });
          await role(db, null);
          const stale = "a".repeat(64);
          await db.query(
            "INSERT INTO private.intake_rate_attempts (bucket_digest, key_digest, tenant_id, created_at) VALUES ($1, $2, $3, now() - interval '11 minutes')",
            [stale, "b".repeat(64), fx.A.tenant],
          );
          await role(db, "service_role");

          const removed = readInteger(
            readRow(
              (await db.query("SELECT public.purge_intake_attempts() AS n"))
                .rows[0],
            ).n,
          );

          await role(db, null);
          expect(removed).toBeGreaterThanOrEqual(1);

          const left = readRows(
            (
              await db.query(
                "SELECT bucket_digest FROM private.intake_rate_attempts WHERE tenant_id = $1",
                [fx.A.tenant],
              )
            ).rows,
          ).map((r) => r.bucket_digest);

          expect(left).not.toContain(stale);
          expect(left).toHaveLength(1);
        }));
    });

    it("the purge skips an old row that a running attempt holds, instead of waiting for it", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const bucket = "c".repeat(64);
        const key = "d".repeat(64);

        try {
          await db.query(
            "INSERT INTO private.intake_rate_attempts (bucket_digest, key_digest, tenant_id, created_at) VALUES ($1, $2, $3, now() - interval '11 minutes')",
            [bucket, key, fx.A.tenant],
          );
          await s1.query("BEGIN");
          await s1.query(
            "SELECT 1 FROM private.intake_rate_attempts WHERE bucket_digest = $1 AND key_digest = $2 FOR UPDATE",
            [bucket, key],
          );
          const pid2 = await pidOf(s2);
          await s2.query("BEGIN");
          await s2.query("SET LOCAL ROLE service_role");

          const purge = launch(
            s2,
            "SELECT public.purge_intake_attempts() AS n",
          );

          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const answer = await purge;
          await s2.query("COMMIT");
          expect({ waited, purge: said(answer) }).toEqual({
            waited: false,
            purge: "committed",
          });
          expect(
            readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM private.intake_rate_attempts WHERE bucket_digest = $1",
                    [bucket],
                  )
                ).rows[0],
              ).n,
            ),
          ).toBe(1);
        } finally {
          await s1.query("ROLLBACK").catch(() => undefined);
          await s2.query("ROLLBACK").catch(() => undefined);
          await db.query(
            "DELETE FROM private.intake_rate_attempts WHERE tenant_id = ANY($1::uuid[])",
            [[fx.A.tenant, fx.B.tenant]],
          );
        }
      }));

    it("two sessions at the edge of the address bucket: the second waits for the first and is refused; one more attempt in all", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        const from = address();

        try {
          await db.query("BEGIN");
          await feeFund(db, fx.A);

          for (let i = 0; i < 29; i += 1) {
            await attemptGift(db, { host: hosts.site, address: from });
          }

          await db.query("COMMIT");
          const pid2 = await pidOf(s2);
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");

          const first = readRow(
            (
              await s1.query(
                ATTEMPT_SQL,
                attemptArgs({ host: hosts.site, address: from }),
              )
            ).rows[0],
          ).r;

          await s2.query("BEGIN");
          await s2.query("SET LOCAL ROLE service_role");

          const second = launch(
            s2,
            ATTEMPT_SQL,
            attemptArgs({ host: hosts.site, address: from }),
          );

          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const answer = await second;
          await s2.query("COMMIT");
          expect({ first, waited, second: said(answer) }).toMatchObject({
            first: { admitted: true },
            waited: true,
            second: "committed",
          });
          expect(answer.ok && readRow(answer.rows[0]).r).toMatchObject({
            admitted: false,
          });
          await expect(attemptRows(fx.A.tenant)).resolves.toBe(30);
        } finally {
          await db.query("ROLLBACK").catch(() => undefined);
          await db.query(
            "DELETE FROM private.intake_rate_attempts WHERE tenant_id = ANY($1::uuid[])",
            [[fx.A.tenant, fx.B.tenant]],
          );
        }
      }));

    describe("closing round Q1: the person's limit holds across organizations (one row for each gift: an organization and a key)", () => {
      const signedIn = (side: Side, actor: Actor, key: string, n: number) =>
        signedInAttempt(side, actor, `192.0.2.${200 + n}`, key);

      it("one person, two organizations, the same keys: six unpaid gifts, and the seventh is refused wherever it is sent", () =>
        inTx(db, async () => {
          const { fx } = await world();
          const actor = await giver(fx.A);
          const keys = [randomUUID(), randomUUID(), randomUUID()];
          let n = 0;

          for (const key of keys) {
            expect((await signedIn(fx.A, actor, key, (n += 1)))?.admitted).toBe(
              true,
            );
            expect((await signedIn(fx.B, actor, key, (n += 1)))?.admitted).toBe(
              true,
            );
          }

          const seventh = randomUUID();
          await expect(
            signedIn(fx.A, actor, seventh, (n += 1)),
          ).resolves.toMatchObject({
            admitted: false,
            bucket: "person",
          });
          await expect(
            signedIn(fx.B, actor, seventh, (n += 1)),
          ).resolves.toMatchObject({
            admitted: false,
            bucket: "person",
          });
          const [repeatKey] = keys;
          assert.isDefined(repeatKey);
          expect((await signedIn(fx.A, actor, repeatKey, 1))?.admitted).toBe(
            true,
          );
        }));

      it("a payment in the second organization does not free the first organization's count (the paid gift is the person's signed-in gift under the same key, which is that login's own: AL-2671 fix round H2)", () =>
        inTx(db, async () => {
          const { fx } = await world();
          const actor = await giver(fx.A);
          const keys = [randomUUID(), randomUUID(), randomUUID()];
          let n = 0;

          for (const key of keys) {
            await signedIn(fx.A, actor, key, (n += 1));
            await signedIn(fx.B, actor, key, (n += 1));

            const gift = begun(
              await signedInStep(
                db,
                {
                  host: CORE,
                  key,
                  lines: [{ fund: fx.B.fund, amount: 1000 }],
                  actor,
                },
                "begin",
              ),
            );

            await replica(
              db,
              "UPDATE public.donations SET status = 'completed' WHERE id = $1",
              [gift.donation_id],
            );
          }

          for (let i = 0; i < 3; i += 1) {
            expect(
              (await signedIn(fx.A, actor, randomUUID(), (n += 1)))?.admitted,
            ).toBe(true);
          }

          await expect(
            signedIn(fx.A, actor, randomUUID(), (n += 1)),
          ).resolves.toMatchObject({ admitted: false, bucket: "person" });
        }));

      it("two sessions: a person's sixth unpaid gift in one organization and another sixth in the other, at once: the second waits for the first and is refused", async () => {
        let user: string | undefined;

        try {
          await twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
            const keys = Array.from({ length: 5 }, () => randomUUID());

            try {
              await db.query("BEGIN");
              const actor = await giver(fx.A);
              user = actor.user_id;
              await donorOfDesignation(db, {
                host: CORE,
                lines: [{ fund: fx.B.fund, amount: 1000 }],
                actor,
              });
              let n = 0;

              for (const key of keys) {
                await signedIn(fx.A, actor, key, (n += 1));
              }

              await db.query("COMMIT");
              const pid2 = await pidOf(s2);
              await s1.query("BEGIN");
              await s1.query("SET LOCAL ROLE service_role");
              const [replayKey] = keys;
              assert.isDefined(replayKey);

              const first = readRow(
                (
                  await s1.query(SIGNED_IN_SQL.fund, [
                    fx.B.fund,
                    "limit",
                    JSON.stringify(
                      signedInRequest(
                        {
                          host: CORE,
                          key: replayKey,
                          lines: [{ fund: fx.B.fund, amount: 1000 }],
                          actor,
                        },
                        { address: "192.0.2.240" },
                      ),
                    ),
                  ])
                ).rows[0],
              ).r;

              await s2.query("BEGIN");
              await s2.query("SET LOCAL ROLE service_role");

              const second = launch(s2, SIGNED_IN_SQL.fund, [
                fx.A.fund,
                "limit",
                JSON.stringify(
                  signedInRequest(
                    {
                      host: CORE,
                      lines: [{ fund: fx.A.fund, amount: 1000 }],
                      actor,
                    },
                    { address: "192.0.2.241" },
                  ),
                ),
              ]);

              const waited = await blockedBy(db, pid2);
              await s1.query("COMMIT");
              const answer = await second;
              await s2.query("COMMIT");
              expect({ first, waited, second: said(answer) }).toMatchObject({
                first: { admitted: true },
                waited: true,
                second: "committed",
              });
              expect(answer.ok && readRow(answer.rows[0]).r).toMatchObject({
                admitted: false,
                bucket: "person",
              });
            } finally {
              await db.query("ROLLBACK").catch(() => undefined);
              await db.query(
                "DELETE FROM private.intake_rate_attempts WHERE tenant_id = ANY($1::uuid[])",
                [[fx.A.tenant, fx.B.tenant]],
              );
            }
          });
        } finally {
          if (user) {
            await db.query("DELETE FROM auth.users WHERE id = $1", [user]);
          }
        }
      });
    });

    it("closing round Q6(e): an attempt trims old rows only of the buckets it holds locks on", () =>
      inTx(db, async () => {
        const { fx, hosts } = await world();
        await role(db, null);
        const other = "e".repeat(64);
        await db.query(
          "INSERT INTO private.intake_rate_attempts (bucket_digest, key_digest, tenant_id, created_at) VALUES ($1, $2, $3, now() - interval '11 minutes')",
          [other, "f".repeat(64), fx.A.tenant],
        );
        await attemptGift(db, { host: hosts.site, address: address() });
        await role(db, null);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.intake_rate_attempts WHERE bucket_digest = $1",
                  [other],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
      }));

    describe("the config read told which surface asks (review 7a; AL-2671 N5 part 2 PR 2: the host path answers the website surface only, and a signed-in config is read on Core by its designation)", () => {
      it("an inactive Site on a shared name gets no account for the website; the shared name asking as donor_account gets nothing, before and after; a signed-in giver on Core still gets the account", () =>
        inTx(db, async () => {
          const { fx, hosts } = await world();
          const both = await dualHost(db, fx.A, hosts);
          await expect(
            configFor(db, both, [{ fund: fx.A.fund }]),
          ).resolves.toEqual([{ connected_account_id: fx.A.account }]);
          await expect(
            configFor(db, both, [{ fund: fx.A.fund }], "donor_account"),
          ).resolves.toEqual([]);
          await role(db, null);
          await db.query(
            "UPDATE public.sites SET status = 'inactive' WHERE id = $1",
            [hosts.siteId],
          );
          await expect(
            configFor(db, both, [{ fund: fx.A.fund }]),
          ).resolves.toEqual([]);
          await expect(
            configFor(db, both, [{ fund: fx.A.fund }], "donor_account"),
          ).resolves.toEqual([]);
          await expect(
            configFor(db, hosts.site, [{ fund: fx.A.fund }], "donor_account"),
          ).resolves.toEqual([]);
          await expect(
            configFor(db, both, [{ fund: fx.A.fund }], "elsewhere"),
          ).resolves.toEqual([]);
          const actor = await giver(fx.A);
          await expect(signedInConfig(fx.A, actor)).resolves.toMatchObject({
            connected_account_id: fx.A.account,
          });
        }));

      it("the way back on Core: a current Site of the designation's organization answers its primary domain; another organization's Site, an inactive one, or none answers nothing", () =>
        inTx(db, async () => {
          const { fx, hosts, hostsB } = await world();
          const actor = await giver(fx.A);
          await role(db, null);
          await db.query(
            "UPDATE public.sites SET primary_domain = $2 WHERE id = $1",
            [hosts.siteId, hosts.site],
          );
          await db.query(
            "UPDATE public.sites SET primary_domain = $2 WHERE id = $1",
            [hostsB.siteId, hostsB.site],
          );

          const wayBack = async (site: string | null) =>
            (await signedInConfig(fx.A, actor, site))?.way_back_host;

          await expect(wayBack(hosts.siteId)).resolves.toBe(hosts.site);
          await expect(wayBack(hostsB.siteId)).resolves.toBeNull();
          await expect(wayBack(null)).resolves.toBeNull();
          await role(db, null);
          await db.query(
            "UPDATE public.sites SET status = 'inactive' WHERE id = $1",
            [hosts.siteId],
          );
          await expect(wayBack(hosts.siteId)).resolves.toBeNull();
        }));
    });
  },
);
