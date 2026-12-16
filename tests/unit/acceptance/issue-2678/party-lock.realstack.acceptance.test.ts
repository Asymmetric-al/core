import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOrSettles,
} from "./harness";
import {
  readColumn,
  readInteger,
  readRowId,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const token = () => randomBytes(32).toString("base64url");
const digest = (t: string) => createHash("sha256").update(t, "utf-8").digest();
const LOGIN_PARTY = "private.login_party(uuid,uuid)";
const MERGE_PAIR = "private.record_claim_merge_candidate(uuid,uuid,uuid)";

const opened = new Set<Client & { pid: number }>();

type World = {
  admin: Client;
  tenant: string;
  login: (
    confirmed?: boolean,
    email?: string,
  ) => Promise<{ user: string; mail: string }>;
  party: (name: string) => Promise<string>;
  donor: (
    party: string,
    columns?: { profile?: string | null; email?: string | null },
  ) => Promise<string>;
  worker: (party: string, user: string) => Promise<string>;
  link: (user: string, party: string) => Promise<void>;
  claim: (user: string, donor: string, mail: string) => Promise<string>;
};

async function inWorld(run: (w: World) => Promise<void>) {
  const admin = new Client({ connectionString: ADMIN_URL });
  const tenant = randomUUID();
  const users: string[] = [];
  await admin.connect();

  try {
    await admin.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'wp5rest2 lock', 'wp5rest2-lock-' || $1::text)",
      [tenant],
    );
    await admin.query(
      "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'L', 'US', 'usd', 'L')",
      [tenant],
    );

    const w: World = {
      admin,
      tenant,
      async login(confirmed = true, email?: string) {
        const user = randomUUID();
        const mail = email ?? `wp5rest2-lock-${user}@example.test`;
        await admin.query(
          `insert into auth.users (id, email, email_confirmed_at) values ($1, $2, ${confirmed ? "now()" : "null"})`,
          [user, mail],
        );
        await admin.query(
          "insert into public.profiles (id, user_id) values ($1, $1) on conflict (id) do nothing",
          [user],
        );
        await admin.query("delete from authz.memberships where user_id = $1", [
          user,
        ]);
        users.push(user);

        return { user, mail };
      },
      async party(name) {
        return readRowId(
          (
            await admin.query(
              "insert into public.parties (tenant_id, display_name) values ($1, $2) returning id",
              [tenant, name],
            )
          ).rows[0],
        );
      },
      async donor(party, columns = {}) {
        const donor = randomUUID();
        await admin.query(
          "insert into public.donors (id, tenant_id, party_id, profile_id, name, email) values ($1, $2, $3, $4, 'Donor', $5)",
          [
            donor,
            tenant,
            party,
            columns.profile ?? null,
            columns.email ?? null,
          ],
        );
        await admin.query(
          "update private.donor_email_provenance set email_source = 'staff' where tenant_id = $1 and donor_id = $2",
          [tenant, donor],
        );

        return donor;
      },
      async worker(party, user) {
        const id = readRowId(
          (
            await admin.query(
              "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1) returning id",
              [tenant, party],
            )
          ).rows[0],
        );

        await admin.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
          [tenant, user, party],
        );

        return id;
      },
      async link(user, party) {
        await admin.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [tenant, user, party],
        );
      },
      async claim(user, donor, mail) {
        const t = token();
        await admin.query(
          `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
           values ($1, $2, $3, $4, $5, now() + interval '1 hour', $3, (select p.email_revision from private.donor_email_provenance p where p.tenant_id = $1 and p.donor_id = $2))`,
          [tenant, donor, mail, user, digest(t)],
        );

        return t;
      },
    };

    await run(w);
  } finally {
    try {
      for (const c of opened) {
        await admin
          .query("select pg_catalog.pg_terminate_backend($1)", [c.pid])
          .catch(() => undefined);
        await c.end().catch(() => undefined);
        opened.delete(c);
      }

      for (const table of [
        "donor_merge_candidates",
        "audit_logs",
        "account_claim_requests",
        "account_links",
        "donation_saga_outbox",
        "donations",
        "missionaries",
        "donors",
        "parties",
      ]) {
        await admin.query(`delete from public.${table} where tenant_id = $1`, [
          tenant,
        ]);
      }

      await admin.query(
        "delete from authz.memberships where tenant_id = $1 or user_id = any($2::uuid[])",
        [tenant, users],
      );
      await admin.query(
        "delete from public.legal_entities where tenant_id = $1",
        [tenant],
      );
      await admin.query("delete from public.tenants where id = $1", [tenant]);
      await admin.query("delete from auth.users where id = any($1::uuid[])", [
        users,
      ]);
    } finally {
      await admin.end();
    }
  }
}

async function session(
  user?: string,
  tenant?: string,
  isolation:
    | "read committed"
    | "repeatable read"
    | "serializable" = "read committed",
) {
  const c = new Client({ connectionString: ADMIN_URL });
  await c.connect();

  try {
    const pid = await backendPid(c);
    const open = Object.assign(c, { pid });
    opened.add(open);
    await c.query(`begin isolation level ${isolation}`);
    await c.query("set local lock_timeout = '20s'");

    if (user && tenant) {
      await c.query(
        `set local role authenticated;
         select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: "authenticated" })}', true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', '${JSON.stringify({ "x-asym-tenant": tenant })}', true);`,
      );
    }

    return open;
  } catch (error) {
    await c.end().catch(() => undefined);
    throw error;
  }
}

const LEGACY_WRITERS = [
  "begin_donation_saga",
  "atomic_create_donation_with_audit",
] as const;

const legacyGiftCode = (
  c: Client,
  tenant: string,
  user: string | null,
  writer: (typeof LEGACY_WRITERS)[number],
) =>
  c
    .query(
      writer === "begin_donation_saga"
        ? "select public.begin_donation_saga(p_tenant_id => $1, p_profile_id => $2, p_actor_user_id => $2, p_amount => 500, p_idempotency_key => $3) r"
        : "select public.atomic_create_donation_with_audit(p_tenant_id => $1, p_donor_profile_id => $2, p_actor_user_id => $2, p_missionary_id => null, p_amount => 300) r",
      writer === "begin_donation_saga"
        ? [tenant, user, randomUUID()]
        : [tenant, user],
    )
    .then(
      () => "ok",
      (error: { code?: string }) => error.code ?? "?",
    );

async function droppedFor(w: World, user: string | null) {
  const before = await state(w, user ?? randomUUID());

  for (const writer of LEGACY_WRITERS) {
    const c = await session();

    try {
      expect([writer, await legacyGiftCode(c, w.tenant, user, writer)]).toEqual(
        [writer, "42883"],
      );
    } finally {
      await finish(c);
    }
  }

  const after = await state(w, user ?? randomUUID());
  expect([after.parties, after.donors, after.gifts]).toEqual([
    before.parties,
    before.donors,
    before.gifts,
  ]);
}

const redeem = (c: Client, tenant: string, t: string) =>
  c
    .query("select public.redeem_account_claim($1, $2) r", [tenant, t])
    .then((r) => r.rows[0].r as { status: string });

async function finish(...clients: (Client & { pid: number })[]) {
  for (const c of clients) {
    await c.query("rollback").catch(() => undefined);
    await c.end().catch(() => undefined);
    opened.delete(c);
  }
}

async function state(w: World, user: string) {
  const q = (sql: string, args: unknown[] = [w.tenant]) =>
    w.admin.query(sql, args).then((r) => r.rows);

  return {
    parties: (await q(
      "select id from public.parties where tenant_id = $1 order by id",
    )) as { id: string }[],
    donors: (await q(
      "select id, party_id, profile_id from public.donors where tenant_id = $1 order by id",
    )) as { id: string; party_id: string; profile_id: string | null }[],
    gifts: (await q(
      "select donor_id from public.donations where tenant_id = $1 order by created_at, id",
    )) as { donor_id: string }[],
    links: (await q(
      "select party_id from public.account_links where tenant_id = $1 and user_id = $2",
      [w.tenant, user],
    )) as { party_id: string }[],
    refusals: (await q(
      "select details->>'reason' reason from public.audit_logs where tenant_id = $1 and user_id = $2 and action = 'account_claim_refused' order by created_at",
      [w.tenant, user],
    )) as { reason: string }[],
    candidates: (await q(
      "select existing_donor_id, incoming_donor_id, confidence, status from public.donor_merge_candidates where tenant_id = $1",
    )) as Record<string, string>[],
  };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest 2, item zero (a) and (b) (issue 2835, 26-27 November; ruling decision-wp5-rest-1-confirm-findings): every writer of a donor or an account link for (organization, login) takes ('donor_party_writer', organization:login), resolves the Party (account link, else sole worker row, else that login's donor), locks it FOR UPDATE and reads its donors: none, one is inserted; one, it is used; more, 21000 and nothing written; the claim takes the same lock before it links, and a login is tied to at most one Party",
  () => {
    it("(a, b) the claim links the claimed donor's Party, and the same person's gift through either dropped legacy writer is 42883 and writes nothing: one donor and one Party, the claimed one (D-18, AL-2681 WP8b; at the base the gift waited on the claim's writer lock and used the claimed donor)", () =>
      inWorld(async (w) => {
        const { user, mail } = await w.login();
        const claimed = await w.party("Claimable");
        const donor = await w.donor(claimed, { email: mail });
        const t = await w.claim(user, donor, mail);
        const claim = await session(user, w.tenant);

        try {
          await expect(redeem(claim, w.tenant, t)).resolves.toEqual({
            status: "linked",
          });
          await claim.query("commit");
        } finally {
          await finish(claim);
        }

        await droppedFor(w, user);
        const after = await state(w, user);
        expect(after.parties).toEqual([{ id: claimed }]);
        expect(after.donors.map((d) => d.id)).toEqual([donor]);
        expect(after.links).toEqual([{ party_id: claimed }]);
      }));

    it("(a, b) a login that already holds its own donor on a new Party, stored as the dropped begin_donation_saga stored a first gift's donor, is refused by the claim with its uniform answer, nothing linked, the claimed donor untouched, the refusal audited as caller_has_other_party and the pair recorded once for staff (D-18, AL-2681 WP8b: the gift writer is dropped, so the donor is stored by the Party writer as its owner; at the base the claim also waited on the gift's writer lock) (D-18, AL-2678 WP5-Expand: the login holds that donor through the account link WP8b's catch-up gave it, never donors.profile_id, so the refusal is audited as caller_already_linked and the link stays the only one)", () =>
      inWorld(async (w) => {
        const { user, mail } = await w.login();
        const claimed = await w.party("Claimable");
        const donor = await w.donor(claimed, { email: mail });
        const t = await w.claim(user, donor, mail);

        const stored = (
          await w.admin.query(
            `insert into public.donors (tenant_id, party_id, giving_preferences, total_given)
             values ($1, public.donor_party_for_insert($1, $2, null, null), '{}'::jsonb, 0) returning id, party_id`,
            [w.tenant, user],
          )
        ).rows[0] as { id: string; party_id: string };

        const own = stored.id;
        await w.admin.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
          [w.tenant, user, stored.party_id],
        );
        const claim = await session(user, w.tenant);

        try {
          const answer = await redeem(claim, w.tenant, t);
          await claim.query("commit");
          const after = await state(w, user);
          expect(answer).toEqual({ status: "refused" });
          expect(after.links).toEqual([{ party_id: stored.party_id }]);
          expect(after.donors.find((d) => d.id === own)).toEqual({
            id: own,
            party_id: stored.party_id,
            profile_id: null,
          });
          expect(after.donors.find((d) => d.id === donor)).toEqual({
            id: donor,
            party_id: claimed,
            profile_id: null,
          });
          expect(
            (
              await w.admin.query(
                "select d.email, c.status from public.donors d join public.account_claim_requests c on c.donor_id = d.id where d.id = $1",
                [donor],
              )
            ).rows,
          ).toEqual([{ email: mail, status: "pending" }]);
          expect(after.refusals).toEqual([{ reason: "caller_already_linked" }]);
          expect(after.candidates).toEqual([
            {
              existing_donor_id: own,
              incoming_donor_id: donor,
              confidence: "possible",
              status: "open",
            },
          ]);

          const again = await session(user, w.tenant);

          try {
            await expect(redeem(again, w.tenant, t)).resolves.toEqual({
              status: "refused",
            });
            await again.query("commit");
          } finally {
            await finish(again);
          }

          expect((await state(w, user)).candidates).toHaveLength(1);
        } finally {
          await finish(claim);
        }
      }));

    it("(b) a login whose sole worker row is on another Party is refused by the claim, nothing linked, and with no donor on that Party no pair is recorded (red: linked) (D-18, AL-2678 WP5-Expand: the login holds that worker row through its account link to the row's Party, never missionaries.profile_id, so the refusal is audited as caller_already_linked and that link stays the only one)", () =>
      inWorld(async (w) => {
        const { user, mail } = await w.login();
        const workerParty = await w.party("Worker");
        await w.worker(workerParty, user);
        const claimed = await w.party("Claimable");
        const donor = await w.donor(claimed, { email: mail });
        const t = await w.claim(user, donor, mail);
        const claim = await session(user, w.tenant);

        try {
          await expect(redeem(claim, w.tenant, t)).resolves.toEqual({
            status: "refused",
          });
          await claim.query("commit");
          const after = await state(w, user);
          expect(after.links).toEqual([{ party_id: workerParty }]);
          expect(after.refusals).toEqual([{ reason: "caller_already_linked" }]);
          expect(after.candidates).toEqual([]);
        } finally {
          await finish(claim);
        }
      }));

    it.each([false, true])(
      "a claim by a login linked to another party is refused and preserves one candidate (reverse candidate already open: %s)",
      (reverse) =>
        inWorld(async (w) => {
          const { user, mail } = await w.login();
          const linked = await w.party("Linked");
          const own = await w.donor(linked);
          await w.link(user, linked);
          const claimed = await w.party("Claimable");
          const donor = await w.donor(claimed, { email: mail });

          if (reverse) {
            await w.admin.query(
              "insert into public.donor_merge_candidates (tenant_id,existing_donor_id,incoming_donor_id,confidence) values ($1,$2,$3,'possible')",
              [w.tenant, donor, own],
            );
          }

          const t = await w.claim(user, donor, mail);

          for (let attempt = 0; attempt < 2; attempt++) {
            const claim = await session(user, w.tenant);

            try {
              await expect(redeem(claim, w.tenant, t)).resolves.toEqual({
                status: "refused",
              });
              await claim.query("commit");
            } finally {
              await finish(claim);
            }
          }

          const after = await state(w, user);
          expect(after.links).toEqual([{ party_id: linked }]);
          expect(after.refusals).toEqual([
            { reason: "caller_already_linked" },
            { reason: "caller_already_linked" },
          ]);
          expect(after.candidates).toEqual([
            {
              existing_donor_id: reverse ? donor : own,
              incoming_donor_id: reverse ? own : donor,
              confidence: "possible",
              status: "open",
            },
          ]);
        }),
    );

    it("(b, fix round F4 of 2859) a login linked to the claimed donor's own Party is refused and offers nothing to staff (guard)", () =>
      inWorld(async (w) => {
        const { user, mail } = await w.login();
        const claimed = await w.party("Claimable");
        const donor = await w.donor(claimed, { email: mail });
        await w.link(user, claimed);
        const t = await w.claim(user, donor, mail);
        const claim = await session(user, w.tenant);

        try {
          await expect(redeem(claim, w.tenant, t)).resolves.toEqual({
            status: "refused",
          });
          await claim.query("commit");
        } finally {
          await finish(claim);
        }

        const after = await state(w, user);
        expect(after.links).toEqual([{ party_id: claimed }]);
        expect(after.candidates).toEqual([]);
      }));

    it.each(["A then B", "B then A"] as const)(
      "(b, fix round F4 of 2859; D-18, AL-2678 WP5 claim A fix round) two logins tied to one Party with one donor, one by its sole worker row and one by an account link, claim at once, %s, the unlinked donor of another Party at the address they share: both refused, the second redemption waiting on the first, and one open candidate for the pair, that Party's donor and the claimed donor (D-18, AL-2678 WP5-Expand: the worker row's login is its account link to the Party, so both refusals are audited as caller_already_linked)",
      (order) =>
        inWorld(async (w) => {
          const a = await w.login();
          const b = await w.login(true, a.mail.toUpperCase());
          const tied = await w.party("Tied");
          await w.worker(tied, a.user);
          const own = await w.donor(tied);
          await w.link(b.user, tied);
          const claimed = await w.party("Claimable");
          const donor = await w.donor(claimed, { email: a.mail });
          const tokenA = await w.claim(a.user, donor, a.mail);
          const tokenB = await w.claim(b.user, donor, a.mail);

          const [firstUser, firstToken, secondUser, secondToken] =
            order === "A then B"
              ? [a.user, tokenA, b.user, tokenB]
              : [b.user, tokenB, a.user, tokenA];

          const first = await session(firstUser, w.tenant);
          let second: Awaited<ReturnType<typeof session>> | undefined;
          let pending: Promise<{ status: string }> | undefined;

          try {
            second = await session(secondUser, w.tenant);
            await expect(redeem(first, w.tenant, firstToken)).resolves.toEqual({
              status: "refused",
            });
            pending = redeem(second, w.tenant, secondToken);

            const waited = await waitsOrSettles(
              w.admin,
              pending,
              second.pid,
              first.pid,
            );

            await first.query("commit");
            await expect(pending).resolves.toEqual({ status: "refused" });
            await second.query("commit");
            expect(
              (await state(w, a.user)).candidates
                .filter((c) => c.status === "open")
                .map((c) => [c.existing_donor_id, c.incoming_donor_id]),
            ).toEqual([[own, donor]]);
            expect((await state(w, a.user)).refusals).toEqual([
              { reason: "caller_already_linked" },
            ]);
            expect((await state(w, a.user)).links).toEqual([
              { party_id: tied },
            ]);
            expect((await state(w, b.user)).refusals).toEqual([
              { reason: "caller_already_linked" },
            ]);
            expect((await state(w, b.user)).links).toEqual([
              { party_id: tied },
            ]);
            expect(waited).toBe("waiting");
          } finally {
            await finish(first);
            await pending?.catch(() => undefined);

            if (second) {
              await finish(second);
            }
          }
        }),
    );

    it("(a) a worker with no account link whose Party already carries a donor with no profile gets 42883 from either dropped legacy writer, and that donor stays the Party's only one (D-18, AL-2681 WP8b; at the base both gifts went to that donor) (D-18, AL-2678 WP5-Expand: 'with no account link' named the base's tie through missionaries.profile_id; a worker's login is now its account link, here the one WP8b's catch-up gave it)", () =>
      inWorld(async (w) => {
        const { user } = await w.login();
        const party = await w.party("Worker");
        await w.worker(party, user);
        const existing = await w.donor(party);
        await droppedFor(w, user);
        expect((await state(w, user)).donors).toEqual([
          { id: existing, party_id: party, profile_id: null },
        ]);
      }));

    it("(a) two logins linked to one Party with no donor each get 42883 from either dropped legacy writer, and no donor is written on that Party (D-18, AL-2681 WP8b; at the base one donor got both gifts and the second waited on the Party row)", () =>
      inWorld(async (w) => {
        const a = await w.login();
        const b = await w.login();
        const party = await w.party("Shared");
        await w.link(a.user, party);
        await w.link(b.user, party);
        await droppedFor(w, a.user);
        await droppedFor(w, b.user);
        expect((await state(w, a.user)).donors).toEqual([]);
      }));

    it("(a) a login whose Party (its sole worker row's) has no donor while the login holds a donor on another Party gets 42883 from either dropped legacy writer, and nothing is written (D-18, AL-2681 WP8b; 21000 at the base) (D-18, AL-2678 WP5-Expand: the worker row's login is its account link)", () =>
      inWorld(async (w) => {
        const { user } = await w.login();
        await w.worker(await w.party("Worker"), user);

        const elsewhere = await w.donor(await w.party("Elsewhere"), {
          profile: user,
        });

        await droppedFor(w, user);
        const after = await state(w, user);
        expect(after.gifts).toEqual([]);
        expect(after.donors.map((d) => d.id)).toEqual([elsewhere]);
      }));

    it("(a) a guest (no login) gift through the dropped begin_donation_saga is 42883 and writes no Party or donor (D-18, AL-2681 WP8b; at the base each guest gift got a new Party and donor without the writer lock)", () =>
      inWorld(async (w) => {
        await droppedFor(w, null);
        expect((await state(w, randomUUID())).parties).toEqual([]);
      }));

    it("(b) the two helpers the claim calls are postgres-owned definers with an empty search path, EXECUTE for tenant_guard only; neither reads auth (red: 42883)", () =>
      inWorld(async (w) => {
        const r = await w.admin.query(
          `select p.oid::regprocedure::text fn, p.prosecdef, pg_get_userbyid(p.proowner) owner, p.proconfig, p.prosrc,
                  (select coalesce(string_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, '+'), '-')
                     from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) grantees
             from pg_proc p where p.oid in ($1::regprocedure, $2::regprocedure) order by 1`,
          [LOGIN_PARTY, MERGE_PAIR],
        );

        expect(
          r.rows.map(({ prosrc, ...rest }) => ({
            ...rest,
            readsAuth: /\bauth\s*\./i.test(prosrc as string),
          })),
        ).toEqual(
          [
            "private.login_party(uuid,uuid)",
            "private.record_claim_merge_candidate(uuid,uuid,uuid)",
          ].map((fn) => ({
            fn,
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
            grantees: "tenant_guard",
            readsAuth: false,
          })),
        );
      }));

    it.each(["repeatable read", "serializable"] as const)(
      "(issue 2835, 28 November, item 1) the claim's redemption refuses %s with 25001 before it reads: no link, no membership, no refusal audited and the claim still pending (red: it links under a snapshot taken before its lock)",
      (level) =>
        inWorld(async (w) => {
          const { user, mail } = await w.login();
          const claimed = await w.party("Claimable");
          const donor = await w.donor(claimed, { email: mail });
          const t = await w.claim(user, donor, mail);
          const claim = await session(user, w.tenant, level);
          let answer: unknown;

          try {
            answer = await redeem(claim, w.tenant, t).then(
              (r) => r,
              (error: { code?: string }) => error.code,
            );
            await claim.query("commit").catch(() => undefined);
          } finally {
            await finish(claim);
          }

          expect(answer).toBe("25001");
          const after = await state(w, user);
          expect(after.links).toEqual([]);
          expect(after.refusals).toEqual([]);
          expect(
            (
              await w.admin.query(
                "select status, token_redeemed_at from public.account_claim_requests where tenant_id = $1",
                [w.tenant],
              )
            ).rows,
          ).toEqual([{ status: "pending", token_redeemed_at: null }]);
          expect(
            readInteger(
              readColumn(
                (
                  await w.admin.query(
                    "select count(*)::int n from authz.memberships where tenant_id = $1 and user_id = $2",
                    [w.tenant, user],
                  )
                ).rows[0],
                "n",
              ),
            ),
          ).toBe(0);
        }),
    );

    it("(issue 2835, 28 November, items 1 and 4) the claim's catalog comment gives its true order: READ COMMITTED only, the organization's row share-locked first, then the donor writer's lock before any other row lock, and when a refusal offers a pair to staff (red: the writer's lock before every row lock)", () =>
      inWorld(async (w) => {
        const comment = (
          await w.admin.query(
            "select obj_description('tenant_guard.redeem_account_claim(uuid,text)'::regprocedure, 'pg_proc') c",
          )
        ).rows[0].c as string;

        expect(comment).toContain(
          "It runs only at READ COMMITTED (25001 otherwise, before any read).",
        );
        expect(comment).toContain(
          "It share-locks the organization's row first, then takes the donor writer's lock (donor_party_writer, organization:caller) before any other row lock",
        );
        expect(comment).toContain(
          "offering that pair to staff only when that Party holds exactly one donor and no open candidate pairs the two in either direction",
        );
      }));
  },
);
