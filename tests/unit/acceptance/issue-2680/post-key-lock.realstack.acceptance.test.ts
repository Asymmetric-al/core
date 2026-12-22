import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import { pgError, ADMIN_URL, IN_MIGRATE_JOB, backendPid } from "./harness";
import {
  checkSql,
  downSql,
  settlesWithoutWaiting,
} from "../issue-2678/harness";
import {
  readBoolean,
  readColumn,
  readRequiredRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FILE = "supabase/migrations/20261127090500_wp7_1b_post_key_lock.sql";
const REVIEW = "supabase/migrations/20261127070000_wp7_1_review.sql";

const LATER_DOWN =
  "supabase/migrations/rollback_20270401010000_al2911_worker_safety_hold.sql";

const RESTRICT =
  "select public.restrict_worker_publication($1, $2, 'restricted', 'Cedar', null, 'Threat reported')";

const MOVE =
  "update public.posts set ministry_assignment_id = $2 where id = $1";

const REACTIONS = [
  "atomic_like_post",
  "atomic_pray_for_post",
  "atomic_fire_post",
  "atomic_unlike_post",
  "atomic_unpray_for_post",
  "atomic_unfire_post",
] as const;

type Fixture = {
  tenant: string;
  author: string;
  admin: string;
  adminAssignment: string;
  donor: string;
  donorAssignment: string;
  party: string;
  ministry: string;
};

async function outcome(call: Promise<unknown>) {
  try {
    await call;

    return "done";
  } catch (error) {
    const err = pgError(error);

    return `${err.code ?? "?"} ${err.message ?? ""}`;
  }
}

const BLOCKED =
  "select $2::int = any(pg_catalog.pg_blocking_pids($1::int)) as blocked";

async function waitedOn(
  observer: Client,
  call: Promise<unknown>,
  waiter: number,
  holder: number,
  ms = 10_000,
) {
  let settled = false;
  call
    .finally(() => {
      settled = true;
    })
    .catch(() => undefined);
  const end = Date.now() + ms;

  for (;;) {
    if (settled) {
      return false;
    }

    if (
      readBoolean(
        readColumn(
          (await observer.query(BLOCKED, [waiter, holder])).rows[0],
          "blocked",
        ),
      )
    ) {
      return true;
    }

    if (Date.now() > end) {
      throw new Error(`backend ${waiter} neither waited nor settled`);
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

async function signIn(
  client: Client,
  user: string,
  tenant: string,
  assignment: string,
) {
  await client.query("begin");

  const sessionId = await fixtureSessionId(
    client,
    "authenticated",
    user,
    tenant,
  );

  await client.query(
    `set local role authenticated;
     select set_config('request.jwt.claims', '${JSON.stringify({ session_id: sessionId, sub: user, role: "authenticated" })}', true),
            set_config('request.jwt.claim.sub', '', true),
            set_config('request.headers', '${JSON.stringify({ "x-asym-tenant": tenant, "x-asym-assignment": assignment })}', true);`,
  );
}

const statements = (sql: string) =>
  sql
    .split("\n")
    .filter((line) => !/^(BEGIN|COMMIT);$/.test(line.trim()))
    .join("\n");

const migrationSql = () =>
  statements(
    readFileSync(FILE, "utf-8")
      .split("\n")
      .filter((line) => !line.startsWith("--"))
      .join("\n"),
  );

function reviewedBody() {
  const text = readFileSync(REVIEW, "utf-8");
  const start = text.indexOf("CREATE FUNCTION private.posts_review_on_write()");
  const open = text.indexOf("AS $$", start) + "AS $$".length;

  return text.slice(open, text.indexOf("$$;", open));
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 1b, item 6: a post whose assignment key changes reads its new worker's Party under a share lock",
  () => {
    async function withFixture(
      linked: boolean,
      run: (
        f: Fixture,
        post: string,
        connections: [Client, Client, Client],
      ) => Promise<void>,
    ) {
      const admin = new Client({ connectionString: ADMIN_URL });
      const first = new Client({ connectionString: ADMIN_URL });
      const second = new Client({ connectionString: ADMIN_URL });

      const f: Fixture = {
        tenant: randomUUID(),
        author: randomUUID(),
        admin: randomUUID(),
        adminAssignment: randomUUID(),
        donor: randomUUID(),
        donorAssignment: randomUUID(),
        party: randomUUID(),
        ministry: randomUUID(),
      };

      const users = [f.author, f.admin, f.donor];
      await admin.connect();

      try {
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2680 key lock', 'acc2680-key-lock-' || $1::text)",
          [f.tenant],
        );
        await admin.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'K', 'US', 'usd', 'K')",
          [f.tenant],
        );
        await admin.query(
          "insert into auth.users (id, email, email_confirmed_at) select u, 'acc2680-key-' || u || '@example.test', now() from unnest($1::uuid[]) u",
          [users],
        );
        await admin.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [users],
        );
        await admin.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, is_tenant_admin) values
             ($1, $2, $5, 'staff', 'development', true, true),
             ($3, $4, $5, 'donor', null, true, false)`,
          [f.adminAssignment, f.admin, f.donorAssignment, f.donor, f.tenant],
        );
        await admin.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Moving worker')",
          [f.party, f.tenant],
        );
        await admin.query(
          "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ($1, $2, $3, $2)",
          [f.ministry, f.tenant, f.party],
        );

        if (linked) {
          await admin.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
            [f.tenant, f.author, f.party],
          );
        }

        const inserted = linked
          ? await admin.query(
              "insert into public.posts (tenant_id, ministry_assignment_id, title, content, status, visibility) values ($1, $2, 'Moving', 'Body', 'published', 'public') returning id, ministry_assignment_id",
              [f.tenant, f.ministry],
            )
          : await admin.query(
              "insert into public.posts (tenant_id, missionary_id, ministry_assignment_id, title, content, status, visibility) values ($1, $2, null, 'Moving', 'Body', 'published', 'public') returning id, ministry_assignment_id",
              [f.tenant, f.author],
            );

        expect(readColumn(inserted.rows[0], "ministry_assignment_id")).toBe(
          linked ? f.ministry : null,
        );
        await first.connect();
        await second.connect();
        await run(f, readRowId(inserted.rows[0]), [first, second, admin]);
      } finally {
        await first.end().catch(() => undefined);
        await second.end().catch(() => undefined);
        await admin.query("rollback").catch(() => undefined);

        for (const sql of [
          "delete from public.audit_logs where tenant_id = $1",
          "delete from public.membership_invitations where tenant_id = $1",
          "delete from public.posts where tenant_id = $1",
          "delete from public.account_links where tenant_id = $1",
          "delete from private.party_restricted where tenant_id = $1",
          "delete from public.missionaries where tenant_id = $1",
          "delete from public.parties where tenant_id = $1",
          "delete from authz.memberships where tenant_id = $1",
          "delete from public.legal_entities where tenant_id = $1",
        ]) {
          await admin.query(sql, [f.tenant]);
        }

        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
        await admin.query("delete from public.tenants where id = $1", [
          f.tenant,
        ]);
        await admin.end();
      }
    }

    const stateOf = async (client: Client, post: string) =>
      readRows(
        (
          await client.query(
            "select ministry_assignment_id, worker_withheld from public.posts where id = $1",
            [post],
          )
        ).rows,
      )[0];

    it("a restriction waiting on a move of a post's key to its worker runs after it, and the moved post ends withheld (D-18, AL-2678 worker-keys expand: derivation ended, so a post's key moves by updating posts.ministry_assignment_id directly)", () =>
      withFixture(false, async (f, post, [mover, restrictor, observer]) => {
        const moverPid = await backendPid(mover);
        const restrictorPid = await backendPid(restrictor);
        await mover.query("begin");
        await mover.query(MOVE, [post, f.ministry]);
        await expect(stateOf(mover, post)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: false,
        });
        await signIn(restrictor, f.admin, f.tenant, f.adminAssignment);

        const restriction = outcome(
          restrictor.query(RESTRICT, [f.tenant, f.party]),
        );

        const waited = await waitedOn(
          observer,
          restriction,
          restrictorPid,
          moverPid,
        );

        await mover.query("commit");
        await expect(restriction).resolves.toBe("done");
        await restrictor.query("commit");
        await expect(stateOf(observer, post)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: true,
        });
        expect(waited).toBe(true);
      }));

    it("a move of a post's key waiting on a restriction of the worker it moves to runs after it, and the moved post ends withheld (D-18, AL-2678 worker-keys expand: derivation ended, so a post's key moves by updating posts.ministry_assignment_id directly)", () =>
      withFixture(false, async (f, post, [restrictor, mover, observer]) => {
        const restrictorPid = await backendPid(restrictor);
        const moverPid = await backendPid(mover);
        await signIn(restrictor, f.admin, f.tenant, f.adminAssignment);
        await restrictor.query(RESTRICT, [f.tenant, f.party]);
        await mover.query("begin");
        const move = outcome(mover.query(MOVE, [post, f.ministry]));
        const waited = await waitedOn(observer, move, moverPid, restrictorPid);
        await restrictor.query("commit");
        await expect(move).resolves.toBe("done");
        await mover.query("commit");
        await expect(stateOf(observer, post)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: true,
        });
        expect(waited).toBe(true);
      }));

    const INVITE =
      "select public.invite_worker(p_tenant_id => $1, p_email => $2, p_party_id => $3, p_display_name => null, p_legal_name => null, p_real_country => null, p_precise_location => null, p_legal_entity_id => null, p_reason => 'Sign in to your record') as r";

    const ACCEPT = "select public.accept_membership_invitation($1, $2)";

    async function invitation(client: Client, f: Fixture) {
      await signIn(client, f.admin, f.tenant, f.adminAssignment);

      const { rows } = await client.query<{
        r: { selector: string; verifier: string };
      }>(INVITE, [f.tenant, `acc2680-key-${f.author}@example.test`, f.party]);

      await client.query("commit");

      return readRequiredRow(rows[0]).r;
    }

    async function asInvited(client: Client, f: Fixture) {
      await client.query("begin");

      const sessionId = await fixtureSessionId(
        client,
        "authenticated",
        f.author,
      );

      await client.query(
        `set local role authenticated;
         select set_config('request.jwt.claims', '${JSON.stringify({ session_id: sessionId, sub: f.author, role: "authenticated" })}', true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', '${JSON.stringify({ "x-asym-tenant": f.tenant })}', true);`,
      );
    }

    it("pull request 2869's acceptance waiting on a restriction of the Party it links runs after it, withholding the worker's keyed post while leaving an unkeyed post untouched (D-18, AL-2678 worker-keys expand: accepting an account link no longer re-keys posts)", () =>
      withFixture(false, async (f, post, [restrictor, acceptor, observer]) => {
        const keyedPost = readRowId(
          (
            await observer.query(
              "insert into public.posts (tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility) values ($1, $2, $3, 'Keyed', 'Body', 'published', 'public') returning id",
              [f.tenant, f.ministry, f.author],
            )
          ).rows[0],
        );

        const link = await invitation(acceptor, f);
        const restrictorPid = await backendPid(restrictor);
        const acceptorPid = await backendPid(acceptor);
        await signIn(restrictor, f.admin, f.tenant, f.adminAssignment);
        await restrictor.query(RESTRICT, [f.tenant, f.party]);
        await asInvited(acceptor, f);

        const acceptance = outcome(
          acceptor.query(ACCEPT, [link.selector, link.verifier]),
        );

        const waited = await waitedOn(
          observer,
          acceptance,
          acceptorPid,
          restrictorPid,
        );

        await restrictor.query("commit");
        await expect(acceptance).resolves.toBe("done");
        await acceptor.query("commit");
        await expect(stateOf(observer, keyedPost)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: true,
        });
        await expect(stateOf(observer, post)).resolves.toEqual({
          ministry_assignment_id: null,
          worker_withheld: false,
        });
        expect(waited).toBe(true);
      }));

    it("a restriction waiting on pull request 2869's acceptance of the Party it restricts runs after it, withholding the worker's keyed post while leaving an unkeyed post untouched (D-18, AL-2678 worker-keys expand: accepting an account link no longer re-keys posts)", () =>
      withFixture(false, async (f, post, [acceptor, restrictor, observer]) => {
        const keyedPost = readRowId(
          (
            await observer.query(
              "insert into public.posts (tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility) values ($1, $2, $3, 'Keyed', 'Body', 'published', 'public') returning id",
              [f.tenant, f.ministry, f.author],
            )
          ).rows[0],
        );

        const link = await invitation(acceptor, f);
        const acceptorPid = await backendPid(acceptor);
        const restrictorPid = await backendPid(restrictor);
        await asInvited(acceptor, f);
        await acceptor.query(ACCEPT, [link.selector, link.verifier]);
        await expect(stateOf(acceptor, keyedPost)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: false,
        });
        await expect(stateOf(acceptor, post)).resolves.toEqual({
          ministry_assignment_id: null,
          worker_withheld: false,
        });
        await signIn(restrictor, f.admin, f.tenant, f.adminAssignment);

        const restriction = outcome(
          restrictor.query(RESTRICT, [f.tenant, f.party]),
        );

        const waited = await waitedOn(
          observer,
          restriction,
          restrictorPid,
          acceptorPid,
        );

        await acceptor.query("commit");
        await expect(restriction).resolves.toBe("done");
        await restrictor.query("commit");
        await expect(stateOf(observer, keyedPost)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: true,
        });
        await expect(stateOf(observer, post)).resolves.toEqual({
          ministry_assignment_id: null,
          worker_withheld: false,
        });
        expect(waited).toBe(true);
      }));

    it("a reaction on a post whose key does not change takes no lock on its worker's Party: each of the six settles while another session holds the Party (D-18, AL-2678 WP5-Expand: the author is the worker's login through its account link)", () =>
      withFixture(true, async (f, post, [holder, reactor, observer]) => {
        const holderPid = await backendPid(holder);
        const reactorPid = await backendPid(reactor);
        await holder.query("begin");
        await holder.query(
          "select 1 from public.parties where id = $1 for update",
          [f.party],
        );

        try {
          for (const fn of REACTIONS) {
            await expect(
              outcome(
                settlesWithoutWaiting(
                  observer,
                  reactor.query(`select public.${fn}($1, $2, $3)`, [
                    post,
                    f.donor,
                    f.tenant,
                  ]),
                  reactorPid,
                  holderPid,
                ),
              ),
              fn,
            ).resolves.toBe("done");
          }
        } finally {
          await holder.query("rollback");
        }

        await expect(stateOf(observer, post)).resolves.toEqual({
          ministry_assignment_id: f.ministry,
          worker_withheld: false,
        });
      }));

    it("its committed check is true on the chain, false under 2863's function, which its Down restores byte for byte; a second run of the file commits the same text", async () => {
      const client = new Client({ connectionString: ADMIN_URL });
      await client.connect();

      const source = () =>
        client
          .query(
            "select prosrc from pg_catalog.pg_proc where oid = 'private.posts_review_on_write()'::pg_catalog.regprocedure",
          )
          .then((r) => readText(readColumn(r.rows[0], "prosrc")));

      const committed = () =>
        client
          .query(checkSql(FILE))
          .then((r) => readBoolean(readColumn(r.rows[0], "committed")));

      try {
        await client.query("begin");
        await expect(committed()).resolves.toBe(true);
        await client.query(statements(readFileSync(LATER_DOWN, "utf-8")));
        await expect(committed()).resolves.toBe(true);
        const head = await source();
        expect(head).not.toBe(reviewedBody());
        await client.query(statements(downSql(FILE)));
        await expect(source()).resolves.toBe(reviewedBody());
        await expect(committed()).resolves.toBe(false);
        await client.query(migrationSql());
        await expect(source()).resolves.toBe(head);
        await expect(committed()).resolves.toBe(true);
        await client.query(migrationSql());
        await expect(source()).resolves.toBe(head);
      } finally {
        await client.query("rollback").catch(() => undefined);
        await client.end();
      }
    });
  },
);
