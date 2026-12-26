import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { expect } from "vitest";

import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  anon,
  database,
  service,
  url,
} from "./identity-keys.postgrest-fixture";

import type { AuthContext } from "../../../../packages/auth/context";
import { fixtureSetting, readResponseText } from "./harness";

export const PEOPLE = ["X", "Y", "U", "S"] as const;

export type Person = (typeof PEOPLE)[number];

export function workspaceFixture() {
  const id = {
    TA: randomUUID(),
    TB: randomUUID(),
    mXA: randomUUID(),
    mXB: randomUUID(),
    mYA: randomUUID(),
    mYB: randomUUID(),
    mUA: randomUUID(),
    mSA: randomUUID(),
    pXA: randomUUID(),
    pXB: randomUUID(),
    pY: randomUUID(),
    pYB: randomUUID(),
    wXA: randomUUID(),
    wXB: randomUUID(),
    wYB: randomUUID(),
    pdXA: randomUUID(),
    pdXB: randomUUID(),
    pdY: randomUUID(),
    pdYB: randomUUID(),
    pdAnon: randomUUID(),
    dXA: randomUUID(),
    dXB: randomUUID(),
    dY: randomUUID(),
    dYB: randomUUID(),
    dAnon: randomUUID(),
    tXA: randomUUID(),
    tXB: randomUUID(),
    tY: randomUUID(),
    tYB: randomUUID(),
    tNull: randomUUID(),
    frXA: randomUUID(),
    frXB: randomUUID(),
    frY: randomUUID(),
    frYB: randomUUID(),
    frAnon: randomUUID(),
    aXA: randomUUID(),
    aY: randomUUID(),
    gXA: randomUUID(),
    gXB: randomUUID(),
    gY: randomUUID(),
    gYB: randomUUID(),
    plXA: randomUUID(),
    postXA: randomUUID(),
    postXB: randomUUID(),
    postY: randomUUID(),
    postYB: randomUUID(),
    pubXA: randomUUID(),
    pubXB: randomUUID(),
    pubY: randomUUID(),
    pubYB: randomUUID(),
  };

  const user: Partial<Record<Person, string>> = {};
  const token: Partial<Record<Person, string>> = {};
  const db = new Client({ connectionString: database });
  let connected = false;

  const publicEnv = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };

  const api = (
    path: string,
    init: Omit<RequestInit, "headers"> & {
      key: string;
      headers?: Record<string, string>;
    },
  ) =>
    fetch(`${url}/${path}`, {
      ...init,
      headers: {
        apikey: init.key,
        Authorization: `Bearer ${init.key}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
    });

  const wY = () => readResponseText(user, "X");

  const membership = (who: Person, tenant: "TA" | "TB") =>
    ({
      X: tenant === "TA" ? id.mXA : id.mXB,
      Y: tenant === "TA" ? id.mYA : id.mYB,
      U: id.mUA,
      S: id.mSA,
    })[who];

  function auth(who: Person, tenant: "TA" | "TB" = "TA"): AuthContext {
    const userId = readResponseText(user, who);
    const role = who === "S" ? "staff" : "missionary";

    return {
      userId,
      email: null,
      tenantId: id[tenant],
      role,
      memberships: membershipsForRole(role, id[tenant]),
      profileId: userId,
      isAuthenticated: true,
      assignment: {
        assignmentId: membership(who, tenant),
        userId,
        tenantId: id[tenant],
        revision: "1",
        membershipRole: role,
        staffRole: role === "staff" ? "development" : null,
        isTenantAdmin: false,
      },
      assignmentDenial: null,
    };
  }

  function request(
    who: Person,
    method: string,
    path: string,
    body?: unknown,
  ): NextRequest {
    const headers = {
      authorization: `Bearer ${token[who]}`,
      "sec-fetch-site": "same-origin",
      "idempotency-key": randomUUID(),
    };

    const hasBody = Boolean(body);

    const init = hasBody
      ? {
          method,
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : { method, headers };

    return new NextRequest(`http://localhost${path}`, init);
  }

  async function provision() {
    if (
      !url ||
      !database ||
      !anon ||
      !service ||
      ![url, database].every((value) =>
        ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
      )
    ) {
      throw new Error("A disposable local Supabase stack is required");
    }

    process.env.NEXT_PUBLIC_SUPABASE_URL = url;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;

    for (const who of PEOPLE) {
      const credentials = {
        email: `wp5c-${who.toLowerCase()}-${id.TA}@example.test`,
        password: randomUUID(),
      };

      const created = await api("auth/v1/admin/users", {
        key: service,
        method: "POST",
        body: JSON.stringify({ ...credentials, email_confirm: true }),
      });

      expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
      user[who] = readResponseText(await created.json(), "id");

      const login = await api("auth/v1/token?grant_type=password", {
        key: anon,
        method: "POST",
        body: JSON.stringify(credentials),
      });

      expect(login.ok, `Sign-in ${who}: ${login.status}`).toBe(true);
      token[who] = readResponseText(await login.json(), "access_token");
    }

    await db.connect();
    connected = true;
    const q = (k: keyof typeof id) => `'${id[k]}'::uuid`;
    const u = (who: Person) => `'${user[who]}'::uuid`;
    await db.query("begin");

    try {
      await db.query(`
        insert into public.tenants (id, name, slug) values
          (${q("TA")}, 'wp5c A', 'wp5c-a-' || ${q("TA")}), (${q("TB")}, 'wp5c B', 'wp5c-b-' || ${q("TB")});
        insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values
          (${q("TA")}, ${q("TA")}, 'A', 'US', 'usd', 'A'), (${q("TB")}, ${q("TB")}, 'B', 'US', 'usd', 'B');
        delete from authz.memberships where user_id in (${u("X")}, ${u("Y")}, ${u("U")}, ${u("S")});
        insert into authz.memberships (id, user_id, tenant_id, role, staff_role) values
          (${q("mXA")}, ${u("X")}, ${q("TA")}, 'missionary', null),
          (${q("mXB")}, ${u("X")}, ${q("TB")}, 'missionary', null),
          (${q("mYA")}, ${u("Y")}, ${q("TA")}, 'missionary', null),
          (${q("mYB")}, ${u("Y")}, ${q("TB")}, 'missionary', null),
          (${q("mUA")}, ${u("U")}, ${q("TA")}, 'missionary', null),
          (${q("mSA")}, ${u("S")}, ${q("TA")}, 'staff', 'development');
        insert into public.parties (id, tenant_id, display_name) values
          (${q("pXA")}, ${q("TA")}, 'X in A'), (${q("pXB")}, ${q("TB")}, 'X in B'), (${q("pY")}, ${q("TA")}, 'Y'),
          (${q("pYB")}, ${q("TB")}, 'Y in B'),
          (${q("pdXA")}, ${q("TA")}, 'Partner of X in A'), (${q("pdXB")}, ${q("TB")}, 'Partner of X in B'),
          (${q("pdY")}, ${q("TA")}, 'Partner of Y'), (${q("pdYB")}, ${q("TB")}, 'Partner of Y in B'),
          (${q("pdAnon")}, ${q("TA")}, 'Quiet partner');
        insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
          (${q("wXA")}, ${q("TA")}, ${q("pXA")}, ${u("X")}, ${q("TA")}),
          (${q("wXB")}, ${q("TB")}, ${q("pXB")}, ${u("X")}, ${q("TB")}),
          (${u("X")}, ${q("TA")}, ${q("pY")}, ${u("Y")}, ${q("TA")}),
          (${q("wYB")}, ${q("TB")}, ${q("pYB")}, ${u("Y")}, ${q("TB")});
        insert into public.account_links (tenant_id, user_id, party_id, linked_via) values
          (${q("TA")}, ${u("X")}, ${q("pXA")}, 'invitation'),
          (${q("TB")}, ${u("X")}, ${q("pXB")}, 'invitation'),
          (${q("TA")}, ${u("Y")}, ${q("pY")}, 'invitation'),
          (${q("TB")}, ${u("Y")}, ${q("pYB")}, 'invitation');
        insert into public.donors (id, tenant_id, party_id, ministry_assignment_id, name, email, giving_preferences, status) values
          (${q("dXA")}, ${q("TA")}, ${q("pdXA")}, ${q("wXA")}, 'Partner of X in A', 'xa-' || ${q("dXA")} || '@example.test', '{"defaultAnonymousToRecipient": false}', 'Active'),
          (${q("dXB")}, ${q("TB")}, ${q("pdXB")}, ${q("wXB")}, 'Partner of X in B', 'xb-' || ${q("dXB")} || '@example.test', '{"defaultAnonymousToRecipient": false}', 'Active'),
          (${q("dY")}, ${q("TA")}, ${q("pdY")}, ${u("X")}, 'Partner of Y', 'y-' || ${q("dY")} || '@example.test', '{"defaultAnonymousToRecipient": false}', 'Active'),
          (${q("dYB")}, ${q("TB")}, ${q("pdYB")}, ${q("wYB")}, 'Partner of Y in B', 'yb-' || ${q("dYB")} || '@example.test', '{"defaultAnonymousToRecipient": false}', 'Active'),
          (${q("dAnon")}, ${q("TA")}, ${q("pdAnon")}, ${q("wXA")}, 'Hidden Quiet Name', 'quiet-' || ${q("dAnon")} || '@example.test', '{}', 'Active');
        insert into public.missionary_tasks (id, tenant_id, ministry_assignment_id, donor_id, title) values
          (${q("tXA")}, ${q("TA")}, ${q("wXA")}, ${q("dXA")}, 'X in A'),
          (${q("tXB")}, ${q("TB")}, ${q("wXB")}, ${q("dXB")}, 'X in B'),
          (${q("tY")}, ${q("TA")}, ${u("X")}, ${q("dY")}, 'Y'),
          (${q("tYB")}, ${q("TB")}, ${q("wYB")}, ${q("dYB")}, 'Y in B');
        insert into public.follower_requests (id, tenant_id, ministry_assignment_id, donor_id, status) values
          (${q("frXA")}, ${q("TA")}, ${q("wXA")}, ${q("dXA")}, 'pending'),
          (${q("frXB")}, ${q("TB")}, ${q("wXB")}, ${q("dXB")}, 'pending'),
          (${q("frY")}, ${q("TA")}, ${u("X")}, ${q("dY")}, 'pending'),
          (${q("frYB")}, ${q("TB")}, ${q("wYB")}, ${q("dYB")}, 'pending'),
          (${q("frAnon")}, ${q("TA")}, ${q("wXA")}, ${q("dAnon")}, 'pending');
        insert into public.donor_activities (id, tenant_id, donor_id, type, title) values
          (${q("aXA")}, ${q("TA")}, ${q("dXA")}, 'note', 'X in A'),
          (${q("aY")}, ${q("TA")}, ${q("dY")}, 'note', 'Y');
        insert into public.donations (id, tenant_id, donor_id, missionary_id, amount, status, intake_format) values
          (${q("gXA")}, ${q("TA")}, ${q("dXA")}, ${q("wXA")}, 1000, 'completed', 'legacy_header'),
          (${q("gXB")}, ${q("TB")}, ${q("dXB")}, ${q("wXB")}, 2000, 'completed', 'legacy_header'),
          (${q("gY")}, ${q("TA")}, ${q("dY")}, ${u("X")}, 3000, 'completed', 'legacy_header'),
          (${q("gYB")}, ${q("TB")}, ${q("dYB")}, ${q("wYB")}, 4000, 'completed', 'legacy_header');
        insert into public.donor_pledges (id, tenant_id, donor_id, missionary_id, amount, status) values
          (${q("plXA")}, ${q("TA")}, ${q("dXA")}, ${q("wXA")}, 500, 'active');
        insert into public.posts (id, tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility) values
          (${q("postXA")}, ${q("TA")}, ${q("wXA")}, ${u("X")}, 'X in A', '<p>A</p>', 'draft', 'public'),
          (${q("postXB")}, ${q("TB")}, ${q("wXB")}, ${u("X")}, 'X in B', '<p>B</p>', 'draft', 'public'),
          (${q("postY")}, ${q("TA")}, ${u("X")}, ${u("Y")}, 'Y', '<p>Y</p>', 'draft', 'public'),
          (${q("postYB")}, ${q("TB")}, ${q("wYB")}, ${u("Y")}, 'Y in B', '<p>YB</p>', 'draft', 'public'),
          (${q("pubXA")}, ${q("TA")}, ${q("wXA")}, ${u("X")}, 'X to partners in A', '<p>A</p>', 'published', 'public'),
          (${q("pubXB")}, ${q("TB")}, ${q("wXB")}, ${u("X")}, 'X to partners in B', '<p>B</p>', 'published', 'public'),
          (${q("pubY")}, ${q("TA")}, ${u("X")}, ${u("Y")}, 'Y to partners', '<p>Y</p>', 'published', 'public'),
          (${q("pubYB")}, ${q("TB")}, ${q("wYB")}, ${u("Y")}, 'Y to partners in B', '<p>YB</p>', 'published', 'public');
      `);
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.posts set review_state = 'approved' where id = any($1::uuid[])",
        [[id.pubXA, id.pubXB, id.pubY, id.pubYB]],
      );
      await db.query("set local session_replication_role = origin");
      await db.query(
        "insert into public.missionary_tasks (id, tenant_id, missionary_id, title, ministry_assignment_id) values ($1, $2, $3, 'No key', null)",
        [id.tNull, id.TA, user.X],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }

  async function cleanup() {
    process.env.NEXT_PUBLIC_SUPABASE_URL = publicEnv.url;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publicEnv.key;
    const tenants = [id.TA, id.TB];
    const failures: string[] = [];

    try {
      if (connected) {
        await db.query("begin");

        for (const table of [
          "audit_logs",
          "posts",
          "donor_activities",
          "follower_requests",
          "missionary_tasks",
          "donor_feed_preferences",
          "donor_pledges",
          "donations",
          "giving_target_entity_locks",
          "crm_command_logs",
          "donors",
          "account_links",
          "missionaries",
          "parties",
          "legal_entities",
        ]) {
          await db.query(
            `delete from public.${table} where tenant_id = any($1::uuid[])`,
            [tenants],
          );
        }

        await db.query(
          "delete from authz.memberships where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await db.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [tenants],
        );
        await db.query("commit");
      }
    } catch (error) {
      await db.query("rollback").catch(() => undefined);
      failures.push(`rows: ${String(error)}`);
    } finally {
      if (connected) {
        await db.end().catch(() => undefined);
      }

      for (const who of PEOPLE) {
        if (user[who]) {
          const deleted = await api(`auth/v1/admin/users/${user[who]}`, {
            key: fixtureSetting(service),
            method: "DELETE",
          });

          if (!deleted.ok) {
            failures.push(`${who}: ${deleted.status}`);
          }
        }
      }
    }

    expect(failures, "what the fixture could not remove").toEqual([]);
  }

  return { id, user, token, db, wY, auth, request, provision, cleanup };
}
