import { z } from "zod";
import { readRow, readRows } from "../../../fixtures/pg-results";
import { randomBytes, randomUUID } from "node:crypto";

import { rpcArgs } from "@asym/database/types";
import type { Database, RpcArgs, RpcFunctionName } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../scripts/lib/psql.mjs";

type Commands<Scope extends "p_tenant_id" | "p_personnel_id"> = {
  [
    Name in RpcFunctionName as Scope extends keyof RpcArgs<Name> ? Name : never
  ]?: Omit<RpcArgs<Name>, Scope>;
};

function* commandEntries<T extends object>(commands: T) {
  for (const name in commands) {
    if (Object.hasOwn(commands, name)) {
      yield { name, args: commands[name] };
    }
  }
}

const api = process.env.N4_SIGN_IN_IT_URL ?? "";
const anon = process.env.N4_SIGN_IN_IT_ANON_KEY ?? "";
const service = process.env.N4_SIGN_IN_IT_SERVICE_KEY ?? "";
const database = process.env.N4_SIGN_IN_IT_DATABASE_URL ?? "";
const ready = Boolean(api && anon && service && database);

const required =
  process.env.N4_SIGN_IN_IT_REQUIRED === "1" ||
  process.env.GITHUB_JOB === "local-supabase";

test.runIf(required && !ready)(
  "requires the local provider and database in the stack job (fails, never skips)",
  () => expect(ready).toBe(true),
);

describe.skipIf(!ready)("staff session deadlines at the Data API", () => {
  const tenants = [randomUUID(), randomUUID()] as const;
  const [tenant, other] = tenants;
  const db = new Client({ connectionString: database });
  const people: string[] = [];
  const password = randomBytes(24).toString("base64url");
  const site = randomUUID();
  const worker = randomUUID();

  const careCalls = {
    create_care_thread_post: { p_content: "Fixture" },
    create_care_private_note: { p_content: "Fixture" },
    upsert_care_goal: { p_title: "Fixture" },
    log_care_activity: { p_type: "contact", p_content: "Fixture" },
    upsert_care_requirement: { p_activity_type: "contact", p_interval_days: 5 },
    set_manual_attention_flag: { p_manual_attention: true },
  } satisfies Commands<"p_personnel_id">;

  let staffEmail: string;
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  let staff: string;
  let first: Awaited<ReturnType<typeof signIn>>;
  let second: typeof first;
  let connected = false;

  async function signIn(email: string) {
    const client = createClient<Database>(api, anon, options);

    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });

    const signedIn = !error && Boolean(data.session);

    if (!signedIn) {
      throw new Error("Fixture sign-in failed");
    }

    const token = data.session.access_token;

    const payload = token.split(".")[1];

    if (payload === undefined) {
      throw new TypeError("Fixture token has no payload");
    }

    const { session_id: id } = z
      .object({ session_id: z.string() })
      .parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")));

    return { id, token };
  }

  async function identity(role: "staff" | "missionary" | "donor") {
    const email = `n6-session-${randomUUID()}@example.test`;
    const admin = createClient<Database>(api, service, options);

    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });

    const created = !error && Boolean(data.user);

    if (!created) {
      throw new Error("Fixture account creation failed");
    }

    people.push(data.user.id);

    for (const org of role === "staff" ? tenants : [tenant]) {
      await db.query(
        "insert into authz.memberships(user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values($1,$2,$3,$4,$5,true)",
        [
          data.user.id,
          org,
          role,
          role === "staff" ? "finance" : null,
          role === "staff",
        ],
      );
    }

    return { user: data.user.id, email };
  }

  function as(session: typeof first, org: string = tenant) {
    return createClient<Database>(api, anon, {
      ...options,
      accessToken: async () => session.token,
      global: { headers: { "x-asym-tenant": org } },
    });
  }

  async function reads(session: typeof first) {
    const sizes = [];

    for (const table of [
      "donors",
      "donations",
      "site_release_heads",
    ] satisfies (keyof Database["public"]["Tables"])[]) {
      const { data, error } = await as(session)
        .from(table)
        .select("tenant_id")
        .eq("tenant_id", tenant);

      expect(error?.code, table).toBeUndefined();
      sizes.push(data?.length);
    }

    return sizes;
  }

  async function writes() {
    return readRows(
      (
        await db.query(
          "select (select count(*) from public.sites where tenant_id=any($1)) sites, (select count(*) from public.audit_logs where tenant_id=any($1)) audits, (select array_agg(display_name order by tenant_id) from public.donor_account_brands where tenant_id=any($1)) brands",
          [tenants],
        )
      ).rows,
    );
  }

  async function connectToStack() {
    if (
      !["localhost", "127.0.0.1", "[::1]"].includes(new URL(api).hostname) ||
      !isLoopbackDatabaseUrl(database)
    ) {
      throw new Error("This fixture requires a loopback stack");
    }

    await db.connect();
    connected = true;

    const guard = await db.query(
      "select to_regprocedure('private.require_fresh_staff_proof(uuid,uuid)') is not null as installed",
    );

    expect(readRow(guard.rows[0]).installed).toBe(true);
  }

  beforeAll(async () => {
    await connectToStack();

    for (const org of tenants) {
      await db.query(
        "insert into public.tenants(id,name,slug) values($1,'Session fixture',$2)",
        [org, `n6-${org}`],
      );
      await db.query(
        "insert into public.donor_portal_hosts(tenant_id) values($1)",
        [org],
      );
    }

    const account = await identity("staff");
    staff = account.user;
    staffEmail = account.email;
    second = await signIn(account.email);

    const party = randomUUID();
    await db.query(
      "insert into public.parties(id,tenant_id,display_name) values($1,$2,'Fixture')",
      [party, tenant],
    );
    await db.query(
      "insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values($1,$1,'Fixture','US','usd','Fixture')",
      [tenant],
    );
    await db.query(
      "with party as (insert into public.parties(id,tenant_id,display_name) values($1,$2,'Fixture') returning id) insert into public.missionaries(id,tenant_id,legal_entity_id,manual_attention,party_id) select $1,$2,$2,false,id from party",
      [worker, tenant],
    );
    await db.query(
      "insert into public.donors(tenant_id,party_id) values($1,$2)",
      [tenant, party],
    );
    await db.query(
      "insert into public.donations(tenant_id,intake_format) values($1,'legacy_header')",
      [tenant],
    );
    await db.query(
      "insert into public.sites(id,tenant_id,name) values($1,$2,'Fixture')",
      [site, tenant],
    );
    await db.query(
      "insert into public.site_release_heads(tenant_id,site_id,doc_kind,doc_id,status,withdrawal_cause) values($1,$2,'page',$3,'withdrawn','manual')",
      [tenant, site, randomUUID()],
    );
  });

  async function startDistinctSession() {
    first = await signIn(staffEmail);
    expect(first.id).not.toBe(second.id);
  }

  beforeEach(startDistinctSession);

  afterAll(async () => {
    if (!connected) {
      return;
    }

    try {
      await db.query("begin");

      for (const table of [
        "private.staff_session_proofs",
        "public.site_release_heads",
        "public.donor_account_brands",
        "public.donor_portal_hosts",
        "public.sites",
        "public.donations",
        "public.donors",
        "public.member_care_activities",
        "public.member_care_private_notes",
        "public.member_care_goals",
        "public.member_care_requirements",
        "public.missionaries",
        "public.parties",
        "public.legal_entities",
        "public.audit_logs",
        "authz.memberships",
      ]) {
        await db.query(`delete from ${table} where tenant_id=any($1)`, [
          tenants,
        ]);
      }

      await db.query("delete from auth.users where id=any($1)", [people]);
      await db.query("delete from public.tenants where id=any($1)", [tenants]);
      await db.query("commit");
    } finally {
      await db.end();
    }
  });

  it("does not use a proof from another organization, another session, or more than ten minutes ago", async () => {
    await expect(reads(first)).resolves.toEqual([1, 1, 1]);

    const record = await db.query(
      "select public.record_staff_proof($1,$2,$3,'password') proved",
      [staff, first.id, tenant],
    );

    expect(readRow(record.rows[0]).proved).toBe(true);

    const brand = (session: typeof first, org: string, name: string) =>
      as(session, org).rpc("set_account_brand", {
        p_tenant_id: org,
        p_display_name: name,
      });

    expect(
      (await brand(first, tenant, "Proved fixture")).error?.code,
    ).toBeUndefined();
    const before = await writes();

    for (const [session, org] of [
      [first, other],
      [second, tenant],
    ] as const) {
      expect((await brand(session, org, "Failed fixture")).error).toMatchObject(
        { code: "42501", hint: "FRESH_PROOF_REQUIRED" },
      );
    }

    await db.query(
      "update private.staff_session_proofs set proved_at=clock_timestamp()-interval '10 minutes 1 second' where session_id=$1",
      [first.id],
    );
    expect((await brand(first, tenant, "Failed fixture")).error).toMatchObject({
      code: "42501",
      hint: "FRESH_PROOF_REQUIRED",
    });
    await expect(writes()).resolves.toEqual(before);
  });

  it.each(["absolute", "idle", "unseen", "ended", "signed out"])(
    "refuses %s staff authority while the provider token is unexpired",
    async (ending) => {
      await db.query(
        "update auth.sessions set created_at=clock_timestamp() where id=$1",
        [first.id],
      );
      await db.query(
        "insert into private.staff_sessions(session_id,last_seen_at) values($1,clock_timestamp()) on conflict(session_id) do update set last_seen_at=excluded.last_seen_at,ended_at=null",
        [first.id],
      );

      if (ending === "absolute") {
        await db.query(
          "update auth.sessions set created_at=clock_timestamp()-interval '12 hours 1 minute' where id=$1",
          [first.id],
        );
      }

      if (ending === "idle") {
        await db.query(
          "update private.staff_sessions set last_seen_at=clock_timestamp()-interval '61 minutes' where session_id=$1",
          [first.id],
        );
      }

      if (ending === "unseen") {
        await db.query(
          "delete from private.staff_sessions where session_id=$1",
          [first.id],
        );
        await db.query(
          "update auth.sessions set created_at=clock_timestamp()-interval '61 minutes' where id=$1",
          [first.id],
        );
      }

      if (ending === "ended") {
        await db.query(
          "update private.staff_sessions set ended_at=clock_timestamp() where session_id=$1",
          [first.id],
        );
      }

      const signOut =
        ending === "signed out"
          ? await createClient<Database>(
              api,
              service,
              options,
            ).auth.admin.signOut(first.token, "local")
          : undefined;

      expect(signOut?.error).toBe(ending === "signed out" ? null : undefined);

      const before = await writes();

      const commands = {
        create_crm_note: {
          p_idempotency_key: null,
          p_title: null,
          p_body: null,
          p_visibility: null,
          p_linked_record_id: null,
          p_linked_record_type: null,
          p_linked_record_label: null,
          p_request_id: null,
        },
        resolve_gift_hold: { p_hold_id: null, p_reason: null },
        pin_organization_fund: { p_fund_id: null },
        add_partner: {
          p_idempotency_key: null,
          p_name: null,
          p_phone: null,
          p_type: null,
          p_frequency: null,
          p_location: null,
          p_request_id: null,
        },
        list_payment_legal_entities: {},
        revoke_membership: { p_membership_id: null, p_reason: null },
        reveal_site_release: { p_release_id: null, p_reason: null },
        create_site: { p_name: "Failed fixture" },
        approve_ministry_update: { p_post_id: null, p_version: null },
        delete_media_asset: { p_asset_id: null },
        contain_media_asset: { p_asset_id: null, p_reason: null },
      } satisfies Commands<"p_tenant_id">;

      for (const { name, args } of commandEntries(commands)) {
        const { error } = await as(first).rpc(
          name,
          rpcArgs(name, {
            ...args,
            p_tenant_id: tenant,
          }),
        );

        expect(error, name).toMatchObject({
          code: "42501",
          hint: "SESSION_EXPIRED",
          message: "Staff verification required.",
        });
      }

      await expect(reads(first)).resolves.toEqual([0, 0, 0]);
      await expect(writes()).resolves.toEqual(before);
    },
  );

  it("keeps exactly six public Member Care wrappers and the workflow listing that refuse at tenant resolution before command admission", async () => {
    const wrappers =
      await db.query(`select p.proname from pg_proc p where p.pronamespace='public'::regnamespace
      and position('authz.current_tenant_id()' in lower(p.prosrc)) > 0
      and exists(select from pg_proc c where c.pronamespace='tenant_guard'::regnamespace
        and c.prosrc ilike '%tenant_guard.begin_human_command(%'
        and strpos(lower(p.prosrc),'tenant_guard.'||c.proname||'(') > strpos(lower(p.prosrc),'authz.current_tenant_id()'))
      order by p.proname`);

    expect(readRows(wrappers.rows).map((row) => row.proname)).toEqual(
      ["admin_workflow_run_summaries", ...Object.keys(careCalls)].sort(),
    );

    const current = await as(first).rpc("admin_workflow_run_summaries");

    expect(current).toMatchObject({ data: [], error: null });

    const state = async () =>
      readRow(
        (
          await db.query(
            `select
      (select count(*) from public.member_care_activities where missionary_id=$1) as activities,
      (select count(*) from public.member_care_private_notes where missionary_id=$1) as notes,
      (select count(*) from public.member_care_goals where missionary_id=$1) as goals,
      (select count(*) from public.member_care_requirements where missionary_id=$1) as requirements,
      (select manual_attention from public.missionaries where id=$1) as flagged`,
            [worker],
          )
        ).rows[0],
      );

    const before = await state();
    await db.query(
      "update auth.sessions set created_at=clock_timestamp()-interval '13 hours' where id=$1",
      [first.id],
    );

    for (const { name, args } of commandEntries(careCalls)) {
      const { error } = await as(first).rpc(name, {
        p_personnel_id: worker,
        ...args,
      });

      expect(error, name).toMatchObject({
        code: "42501",
        hint: null,
        message: "Member care writes require an active tenant assignment.",
      });
      await expect(state(), name).resolves.toEqual(before);
    }

    const expired = await as(first).rpc("admin_workflow_run_summaries");

    expect(expired).toMatchObject({
      data: null,
      error: {
        code: "42501",
        hint: null,
        message:
          "Workflow summaries require Mission Control dashboard access in the selected tenant.",
      },
    });
  });

  it.each(["donor", "missionary"] as const)(
    "keeps a %s-only person's reads and commands at thirteen hours",
    async (role) => {
      const { email } = await identity(role);
      const session = await signIn(email);
      await db.query(
        "update auth.sessions set created_at=clock_timestamp()-interval '13 hours' where id=$1",
        [session.id],
      );
      const client = as(session);

      const assignment = await client.rpc("resolve_command_assignment", {
        p_tenant_id: tenant,
      });

      expect(assignment.error?.code).toBeUndefined();
      const data = z.object({ role: z.string() }).parse(assignment.data);
      expect(data.role).toBe(role);

      const read = await client
        .from("field_policies")
        .select("visible")
        .limit(1);

      expect(read.error?.code).toBeUndefined();
      expect(read.data).toHaveLength(1);
    },
  );
});
