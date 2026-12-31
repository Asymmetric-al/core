import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  CORE_DONOR_NAME,
  IN_MIGRATE_JOB,
  actorOf,
  attempt,
  blockedBy,
  donorAssignment,
  existingDonor,
  giver,
  inTx,
  person,
  pidOf,
  revoke,
  role,
  said,
  step,
  stepRequest,
  STEP_SQL,
  suspend,
  world,
} from "./n5-2-signed-in-checkout-harness";
import type { Anchor, Giver, Side } from "./n5-2-signed-in-checkout-harness";
import { asCaller, endClean } from "../issue-2681/wp8a-rest1-harness";
import { restartKit } from "../issue-2685/al813-restart-harness";
import { firstMonthlyCheckout } from "../issue-2685/monthly-checkout-fixture";
import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const nameRow = z.object({
  tenant_id: z.uuid(),
  display_name: z.string(),
});

const plain = (id: string) => `org-${id.replaceAll("-", "")}`;

const unique = (word = "mission") => `${word}-${randomUUID().slice(0, 8)}`;

const STEPS = [
  "config",
  "limit",
  "check",
  "begin",
  "checked_begin",
  "guest_way",
];

const MIGRATION = "20270357366720_al2671_donor_account_names.sql";

const statementsOf = (name: string) =>
  readFileSync(
    new URL(`../../../../supabase/migrations/${name}`, import.meta.url),
    "utf-8",
  ).replaceAll(/^(?:BEGIN|COMMIT);$/gm, "");

const UNKNOWN_GIFT = "22023 target_not_found";

describe.skipIf(!ADMIN_URL)(
  "each organization's donor account has its own address (AL-2671, FR-59)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(() => endClean(db));

    async function organization(slug: string, client = db) {
      const id = randomUUID();
      await client.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Name of it', $2)",
        [id, slug],
      );

      return id;
    }

    async function labelOf(tenant: string, client = db) {
      const { rows } = await client.query(
        "SELECT public.donor_account_label($1) AS label",
        [tenant],
      );

      return z
        .tuple([z.object({ label: z.string().nullable() })])
        .parse(rows)[0].label;
    }

    async function resolve(label: string, as = "anon") {
      await role(db, as);

      const answer = await attempt(
        db,
        "SELECT * FROM public.resolve_donor_account_name($1)",
        [label],
      );

      await role(db, null);

      return answer.ok ? z.array(nameRow).parse(answer.rows) : said(answer);
    }

    const setStatus = (tenant: string, status: string) =>
      db.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
        tenant,
        status,
      ]);

    it("names a new organization by its slug, and keeps that name when the slug changes", () =>
      inTx(db, async () => {
        const slug = unique();
        const tenant = await organization(slug);
        await expect(labelOf(tenant)).resolves.toBe(slug);
        await db.query("UPDATE public.tenants SET slug = $2 WHERE id = $1", [
          tenant,
          unique("renamed"),
        ]);
        await expect(labelOf(tenant)).resolves.toBe(slug);
        await expect(resolve(slug)).resolves.toEqual([
          { tenant_id: tenant, display_name: "Name of it" },
        ]);
      }));

    it.each([
      ["is reserved", "admin"],
      ["looks like an encoded name", "xn--mission"],
      ["is longer than a host label", "m".repeat(64)],
      ["starts with a dash", "-mission"],
      ["looks like another organization's plain name", plain(randomUUID())],
    ])("uses the organization's id when its slug %s", (_label, slug) =>
      inTx(db, async () => {
        await db.query("UPDATE public.tenants SET slug = $2 WHERE slug = $1", [
          slug,
          unique("moved"),
        ]);

        const id = randomUUID();

        const { rows } = await db.query(
          "SELECT private.donor_account_label_for($1, $2) AS label",
          [id, slug],
        );

        expect(rows).toEqual([{ label: plain(id) }]);
      }),
    );

    it("uses the organization's id when its slug is the address of another, which keeps it", () =>
      inTx(db, async () => {
        const slug = unique();
        const first = await organization(slug);
        await db.query("UPDATE public.tenants SET slug = $2 WHERE id = $1", [
          first,
          unique("renamed"),
        ]);
        const second = await organization(slug);
        await expect(labelOf(first)).resolves.toBe(slug);
        await expect(labelOf(second)).resolves.toBe(plain(second));
        await expect(resolve(slug)).resolves.toMatchObject([
          { tenant_id: first },
        ]);
      }));

    it("adds both of two organizations that ask for one name at the same moment", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();
      const label = unique();

      const holds = (client: Client, tenant: string) =>
        client.query(
          "INSERT INTO private.donor_account_names (label, tenant_id) VALUES ($1, $2)",
          [label, tenant],
        );

      try {
        await db.query("BEGIN");
        await other.query("BEGIN");
        const waiting = await pidOf(other);
        const first = await organization(unique());
        await db.query(
          "DELETE FROM private.donor_account_names WHERE tenant_id = $1",
          [first],
        );
        await holds(db, first);

        const id = randomUUID();

        const second = other.query(
          "INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Second', $2)",
          [id, label],
        );

        await expect(blockedBy(db, waiting)).resolves.toBe(true);
        await db.query("COMMIT");
        await second;
        await expect(labelOf(id, other)).resolves.toBe(plain(id));
        await other.query("ROLLBACK");
        await db.query("DELETE FROM public.tenants WHERE id = $1", [first]);
      } finally {
        await db.query("ROLLBACK");
        await other.end();
      }
    });

    it("leads nobody to a closed organization, and still leads to a suspended one", () =>
      inTx(db, async () => {
        const slug = unique();
        const tenant = await organization(slug);
        await setStatus(tenant, "suspended");
        await expect(resolve(slug)).resolves.toHaveLength(1);
        await expect(labelOf(tenant)).resolves.toBe(slug);
        await setStatus(tenant, "closed");
        await expect(resolve(slug)).resolves.toEqual([]);
        await expect(resolve(unique())).resolves.toEqual([]);
        await expect(labelOf(tenant)).resolves.toBeNull();
      }));

    it("lets an organization be deleted, and its name goes with it", () =>
      inTx(db, async () => {
        const slug = unique();
        const tenant = await organization(slug);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query("DELETE FROM public.tenants WHERE id = $1", [tenant]);

        const { rows } = await db.query(
          "SELECT 1 FROM private.donor_account_names WHERE label = $1",
          [slug],
        );

        expect(rows).toEqual([]);
      }));

    it("never gives an organization's address to another one, also when the migration is taken back and applied again", () =>
      inTx(db, async () => {
        const names = async () => {
          const { rows } = await db.query(
            "SELECT label, tenant_id, is_current, created_at FROM private.donor_account_names ORDER BY label",
          );

          return z
            .array(
              z.object({
                label: z.string(),
                tenant_id: z.string(),
                is_current: z.boolean(),
                created_at: z.date(),
              }),
            )
            .parse(rows);
        };

        const slugs = [unique(), unique("leaving"), unique("later")] as const;
        const [slug, leavingSlug, laterSlug] = slugs;
        const first = await organization(slug);
        const leaving = await organization(leavingSlug);
        await db.query("UPDATE public.tenants SET slug = $2 WHERE id = $1", [
          first,
          unique("renamed"),
        ]);
        const second = await organization(slug);
        const before = await names();

        await db.query(statementsOf(`rollback_${MIGRATION}`));
        await expect(names()).resolves.toEqual(before);

        const { rows } = await db.query(
          "SELECT pg_catalog.to_regprocedure('public.resolve_donor_account_name(text)') AS read",
        );

        expect(rows).toEqual([{ read: null }]);

        const later = await organization(laterSlug);
        const reused = await organization(unique("reused"));
        await db.query("DELETE FROM public.tenants WHERE id = $1", [leaving]);
        await db.query("UPDATE public.tenants SET slug = $2 WHERE id = $1", [
          second,
          unique("moved"),
        ]);
        await db.query("UPDATE public.tenants SET slug = $2 WHERE id = $1", [
          reused,
          slug,
        ]);

        await db.query(statementsOf(MIGRATION));

        await expect(resolve(slug)).resolves.toMatchObject([
          { tenant_id: first },
        ]);
        await expect(labelOf(first)).resolves.toBe(slug);
        await expect(labelOf(second)).resolves.toBe(plain(second));
        await expect(labelOf(later)).resolves.toBe(laterSlug);
        await expect(labelOf(reused)).resolves.toBe(plain(reused));
        await expect(resolve(leavingSlug)).resolves.toEqual([]);

        const after = await names();
        expect(
          after.filter(({ tenant_id: id }) => id !== later && id !== reused),
        ).toEqual(before.filter(({ tenant_id: id }) => id !== leaving));

        const { rows: unnamed } = await db.query(
          `SELECT t.id FROM public.tenants AS t
            WHERE (SELECT count(*) FROM private.donor_account_names AS n
                    WHERE n.tenant_id = t.id AND n.is_current) <> 1`,
        );

        expect(unnamed).toEqual([]);

        const added = unique("added");
        await expect(labelOf(await organization(added))).resolves.toBe(added);
      }));

    it("lets a visitor read an organization by its label and nothing else", () =>
      inTx(db, async () => {
        const slug = unique();
        const tenant = await organization(slug);

        const asked = async (as: string, sql: string, value: string) => {
          await role(db, as);
          const answer = await attempt(db, sql, [value]);
          await role(db, null);

          return answer.ok ? "ok" : answer.code;
        };

        const answers = async (sql: string, value: string) => {
          const seen: (string | undefined)[] = [];

          for (const as of ["anon", "authenticated", "service_role"]) {
            seen.push(await asked(as, sql, value));
          }

          return seen;
        };

        await expect(
          answers("SELECT * FROM public.resolve_donor_account_name($1)", slug),
        ).resolves.toEqual(["ok", "42501", "42501"]);
        await expect(
          answers("SELECT public.donor_account_label($1)", tenant),
        ).resolves.toEqual(["42501", "42501", "ok"]);
        await expect(
          answers("SELECT public.caller_has_donor_history_at($1)", tenant),
        ).resolves.toEqual(["42501", "ok", "42501"]);
        await expect(
          answers(
            "SELECT label FROM private.donor_account_names WHERE tenant_id = $1",
            tenant,
          ),
        ).resolves.toEqual(["42501", "42501", "42501"]);
      }));

    it("tells a caller about their own past at one organization, and nothing about another", () =>
      inTx(db, async () => {
        const { A, B } = await world(db);
        const g = await giver(db, [A, B]);
        const linked = await person(db, A, { link: true });

        const history = async (user: string, side: Side) => {
          const answer = await asCaller(
            db,
            { user, tenant: side.tenant, assignment: randomUUID() },
            "SELECT public.caller_has_donor_history_at($1) AS r",
            [side.tenant],
            null,
          );

          return answer.ok ? answer.rows[0] : said(answer);
        };

        await expect(history(g.user, A)).resolves.toEqual({ r: false });
        await role(db, null);
        await revoke(db, g.assignments[A.tenant]);
        await expect(history(g.user, A)).resolves.toEqual({ r: true });
        await expect(history(g.user, B)).resolves.toEqual({ r: false });
        await expect(history(linked.user, A)).resolves.toEqual({ r: true });
        await expect(history(linked.user, B)).resolves.toEqual({ r: false });
      }));

    async function asService() {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
    }

    async function stepAt(
      anchor: Anchor,
      name: string,
      who: Giver,
      organizationId: string | null,
      lines: Parameters<typeof stepRequest>[0]["lines"],
    ) {
      await asService();

      const answer = await attempt(
        db,
        "fund" in anchor ? STEP_SQL.fund : STEP_SQL.missionary,
        [
          "fund" in anchor ? anchor.fund : anchor.missionary,
          name,
          JSON.stringify({
            ...stepRequest({ giver: who, lines, targets: lines }),
            account_organization: organizationId,
          }),
        ],
      );

      await role(db, null);

      return said(answer);
    }

    it.each(["worker", "fund"])(
      "refuses another organization's one-time gift to a %s in every step as it refuses an unknown one, for a person who gives to both",
      (kind) =>
        inTx(db, async () => {
          const { A, B, workerA, workerB } = await world(db);

          const anchorOf = (worker: string, fund: string): Anchor =>
            kind === "fund" ? { fund } : { missionary: worker };

          const here = anchorOf(workerA, A.fund);
          const there = anchorOf(workerB, B.fund);
          const g = await giver(db, [A, B]);
          const lines = [{ ...there, amount: 2500 }];
          const own = [{ ...here, amount: 2500 }];

          for (const name of STEPS) {
            for (const at of [A.tenant, null, "x"]) {
              await expect(
                stepAt(there, name, g, at, lines),
                `${name} ${at}`,
              ).resolves.toBe(UNKNOWN_GIFT);
            }

            await expect(
              stepAt(
                anchorOf(randomUUID(), randomUUID()),
                name,
                g,
                A.tenant,
                lines,
              ),
            ).resolves.toBe(UNKNOWN_GIFT);

            const without = said(
              await step(db, here, name, {
                giver: g,
                lines: own,
                targets: own,
              }),
            );

            expect([without, name]).toEqual(["ok", name]);
            await expect(
              stepAt(here, name, g, A.tenant, own),
              name,
            ).resolves.toBe(without);
          }
        }),
    );

    it.each(["worker", "fund"])(
      "refuses another organization's monthly gift to a %s, and takes the own one no differently than before",
      (kind) =>
        inTx(db, async () => {
          const { A, B, workerA, workerB } = await world(db);
          const toFund = kind === "fund";
          const here = toFund ? A.fund : workerA;
          const elsewhere = toFund ? B.fund : workerB;
          const kit = restartKit(db);
          const g = await kit.newGiver(A);
          await donorAssignment(db, B.tenant, g.user);
          const there = await existingDonor(db, B, { name: "Ada Giver" });
          await db.query(
            `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
           SELECT tenant_id, $2, party_id, 'account_claim' FROM public.donors WHERE id = $1`,
            [there, g.user],
          );

          const begin = async (
            target: string,
            organizationOf?: string | null,
          ) => {
            const { result } = await firstMonthlyCheckout(
              db,
              async (anchorDate) => {
                const { args } = recurringCommand(
                  CORE_DONOR_NAME,
                  {
                    key: randomUUID(),
                    surface: "donor_account",
                    mode: "signed_in",
                    cadence: "monthly",
                    anchorDate,
                    paymentMethod: "card",
                    isAnonymous: false,
                    coverFees: false,
                    lines: [
                      toFund
                        ? { fundId: target, amountCents: 2500 }
                        : { missionaryId: target, amountCents: 2500 },
                    ],
                    contact: {
                      email: g.email,
                      firstName: "Ada",
                      lastName: "Giver",
                    },
                    challengeToken: "test",
                  },
                  { user_id: g.user, email: g.email, email_confirmed: true },
                  organizationOf === undefined
                    ? {}
                    : { account_organization: organizationOf },
                );

                await asService();

                const answer = await attempt(
                  db,
                  toFund
                    ? "SELECT public.signed_in_recurring_gift_for_fund($1::uuid, $2::jsonb) AS r"
                    : "SELECT public.signed_in_recurring_gift_for_worker($1::uuid, $2::jsonb) AS r",
                  [target, JSON.stringify("p_req" in args ? args.p_req : {})],
                );

                await role(db, null);

                return answer;
              },
            );

            return said(result);
          };

          const refused = "42501 donor_assignment_required";
          await expect(begin(here)).resolves.toBe("ok");
          await expect(begin(here, A.tenant)).resolves.toBe("ok");
          await expect(begin(elsewhere)).resolves.toBe("ok");
          await expect(begin(elsewhere, B.tenant)).resolves.toBe("ok");
          await expect(begin(elsewhere, A.tenant)).resolves.toBe(refused);
          await expect(begin(elsewhere, null)).resolves.toBe(refused);
          await expect(begin(randomUUID(), A.tenant)).resolves.toBe(refused);
        }),
    );

    it("offers a stopped monthly gift again at its own organization only", () =>
      inTx(db, async () => {
        const kit = restartKit(db);
        const { A, B, workerA } = await world(db);

        const gift = await kit.stopped(A, [
          { missionary: workerA, cents: 2500 },
        ]);

        await donorAssignment(db, B.tenant, gift.giver.user);

        const terms = async (
          group: string,
          extra: { account_organization?: string | null } = {},
        ) => {
          await role(db, "service_role");

          const answer = await attempt(
            db,
            "SELECT public.recurring_restart_terms($1, $2::jsonb) AS r",
            [
              group,
              JSON.stringify({
                ...actorOf({
                  user: gift.giver.user,
                  email: gift.giver.email,
                  confirmed: true,
                }),
                ...extra,
              }),
            ],
          );

          await role(db, null);

          return answer.ok ? answer.rows : said(answer);
        };

        const before = await terms(gift.group);
        expect(before).toMatchObject([{ r: { state: "ready" } }]);
        await expect(
          terms(gift.group, { account_organization: A.tenant }),
        ).resolves.toEqual(before);

        for (const at of [B.tenant, null]) {
          await expect(
            terms(gift.group, { account_organization: at }),
          ).resolves.toBe("P0002 restart_unavailable");
        }

        await expect(terms(randomUUID())).resolves.toBe(
          "P0002 restart_unavailable",
        );
      }));

    it("names every suspended organization to a donor of two, so that each address leads to its own monthly gifts", () =>
      inTx(db, async () => {
        const { A, B } = await world(db);
        const g = await giver(db, [A, B]);
        await role(db, null);
        await suspend(db, A.tenant);
        await suspend(db, B.tenant);

        const answer = await asCaller(
          db,
          {
            user: g.user,
            tenant: A.tenant,
            assignment: z.string().parse(g.assignments[A.tenant]),
          },
          "SELECT tenant_id FROM public.current_user_suspended_donor_assignments() ORDER BY tenant_id",
          [],
          null,
        );

        expect(answer).toMatchObject({
          ok: true,
          rows: [A.tenant, B.tenant]
            .toSorted((a, b) => (a < b ? -1 : 1))
            .map((tenant_id) => ({ tenant_id })),
        });
      }));
  },
);
