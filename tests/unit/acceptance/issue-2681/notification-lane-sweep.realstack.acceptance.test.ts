import { z } from "zod";
import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laneAdmin,
  laneAttempts,
  laneChannel,
  laneOrg,
  laneRecord,
  laneRow,
  laneSender,
  pauseLaneOrgs,
  removeLaneOrgs,
  serviceClient,
} from "./notification-lane-harness";
import type { LaneOrg } from "./notification-lane-harness";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { runEveNotificationSweep } from "../../../../packages/eve-runtime/src/notifications/sweep";
import { readRow, readRows, readText } from "./postgres-result";

const WEBHOOK = "https://discord.com/api/webhooks/2681/lane-sweep-token";

type Call = {
  url: string;
  authorization: string | null;
  body: ReturnType<typeof readRow>;
};

type HttpFixture = { calls: Call[]; faults: Set<string>; status: number };

const http = vi.hoisted((): HttpFixture => ({
  calls: [],
  faults: new Set<string>(),
  status: 200,
}));

vi.hoisted(() => {
  if (process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL) {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "notification-test-client");
    vi.stubEnv("RESEND_BASE_URL", "https://api.resend.com");
  }
});

type Consult = {
  actorId: string;
  sessionId: string;
  targetKey: string;
  tenantId: string;
};

type ConsultFixture = { calls: Consult[]; refused: Set<string> };

const consults = vi.hoisted((): ConsultFixture => ({
  calls: [],
  refused: new Set<string>(),
}));

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input instanceof Request ? input.url : input);
  const headers = new Headers(init?.headers);

  const inputBody = init?.body ?? "{}";
  const body = readRow(JSON.parse(readText(inputBody)));

  http.calls.push({
    url,
    authorization: headers.get("authorization"),
    body,
  });

  const id = url.startsWith("https://api.resend.com/")
    ? `re_${randomUUID()}`
    : `discord-${randomUUID()}`;

  return Response.json(
    { id },
    {
      status: http.status,
      headers: { "content-type": "application/json" },
    },
  );
}

const transportFailures: unknown[] = [];

async function sweepRequest(input: RequestInfo | URL, init?: RequestInit) {
  try {
    const url = new URL(input instanceof Request ? input.url : input);

    if (
      init?.method === "POST" &&
      (url.href === `${WEBHOOK}?wait=true` ||
        url.href === "https://api.resend.com/emails")
    ) {
      return await provider(input, init);
    }

    if (
      url.origin !== "https://example.supabase.co" ||
      new Headers(init?.headers).get("apikey") !== "notification-test-client"
    ) {
      throw new Error("Unexpected sweep client");
    }

    const client = serviceClient(ADMIN_URL);
    const { pathname, searchParams } = url;
    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

    if (rpc && init?.method === "POST" && searchParams.size === 0) {
      const params = readRow(await new Response(init.body).json());

      if (rpc === "read_eve_governance_for_worker") {
        return Response.json({
          release_enabled: true,
          emergency_off: false,
          kill_switch_state: {
            all_automation: false,
            active_runs: false,
            github_actions: false,
            production_writes: false,
            sandbox_networking: false,
            dynamic_workflows: false,
            model_policy_changes: false,
            force_approval: false,
          },
          policy_status: "ready",
          policy_summary: null,
          state_version: 7,
          updated_at: new Date().toISOString(),
        });
      }

      if (rpc === "consult_eve_runtime_budget_policy") {
        const tenantId = readText(params.p_tenant_id);

        if (params.p_action_id !== "engineering.notification.deliver") {
          throw new Error("Unexpected notification action");
        }

        consults.calls.push({
          actorId: readText(params.p_actor_id),
          sessionId: readText(params.p_session_id),
          targetKey: readText(params.p_target_key),
          tenantId,
        });

        const refused = consults.refused.has(tenantId);

        return Response.json({
          actionId: "engineering.notification.deliver",
          decision: refused ? "pause" : "allow",
          reason: refused ? "budget_exhausted" : "operational_policy_allowed",
          trustZone: "engineering",
          writeClass: "operational",
        });
      }

      if (
        rpc === "claim_eve_notification_record" &&
        http.faults.has(readText(params.p_notification_id))
      ) {
        return Response.json(
          { message: "connection reset by peer" },
          { status: 400 },
        );
      }

      if (
        ![
          "due_eve_notification_records",
          "claim_eve_notification_record",
          "read_eve_notification_worker_context",
          "complete_eve_notification_attempt",
          "defer_eve_notification_attempt",
        ].includes(rpc)
      ) {
        throw new Error(`Unexpected notification RPC ${rpc}`);
      }

      const { data, error } = await client.rpc(rpc, params);

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 400 });
    }

    const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

    if (
      init?.method === "POST" &&
      searchParams.size === 0 &&
      (table === "eve_session_ownership" || table === "eve_audit_events")
    ) {
      const row = z
        .record(z.string(), z.json())
        .parse(await new Response(init.body).json());

      const { data, error } = await client.from(table).insert(row);

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 400 });
    }

    if (
      !table ||
      init?.method !== "GET" ||
      !["eve_session_ownership", "eve_notification_records"].includes(table)
    ) {
      throw new Error(`Unexpected notification read ${pathname}`);
    }

    const query = client
      .from(table)
      .select(readText(searchParams.get("select")));

    for (const [field, value] of searchParams) {
      if (field === "select" || field === "offset" || field === "limit") {
        continue;
      }

      if (value.startsWith("eq.")) {
        query.eq(field, value.slice(3));
      } else {
        throw new Error(`Unexpected notification filter ${field}`);
      }
    }

    const offset = searchParams.get("offset");
    const limit = searchParams.get("limit");

    if (limit !== null || offset !== null) {
      if (
        limit === null ||
        !/^\d+$/.test(limit) ||
        (offset !== null && !/^\d+$/.test(offset))
      ) {
        throw new Error("Invalid notification bounds");
      }

      const count = Number.parseInt(limit, 10);

      if (offset === null) {
        query.limit(count);
      } else {
        const start = Number.parseInt(offset, 10);

        query.range(start, start + count - 1);
      }
    }

    const { data, error } = await query;

    return error === null
      ? Response.json(data)
      : Response.json(error, { status: 400 });
  } catch (error) {
    transportFailures.push(error);
    throw error;
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the notification sweep serves each record under its own organization, replaced only at the providers' HTTP boundary (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];

    const org = async (
      label: string,
      channel?: Parameters<typeof laneOrg>[2],
    ) => {
      const made = await laneOrg(db, label, channel);
      orgs.push(made);

      return made;
    };

    const sessionOrg = async (id: string, attempt = 1) =>
      (
        await db.query<{ tenant_id: string | null }>(
          "SELECT tenant_id FROM public.eve_session_ownership WHERE session_id = $1",
          [`notification:${id}:${attempt}`],
        )
      ).rows[0]?.tenant_id;

    const auditOrgs = async (id: string) =>
      (
        await db.query<{ tenant_id: string | null }>(
          "SELECT DISTINCT tenant_id FROM public.eve_audit_events WHERE target = $1",
          [`notification:${id}`],
        )
      ).rows.map((row) => row.tenant_id);

    const auditOutcomes = async (id: string) =>
      readRows(
        (
          await db.query(
            "SELECT tenant_id, action, evidence_summary::jsonb ->> 'errorCode' AS error_code, evidence_summary::jsonb ->> 'reason' AS reason FROM public.eve_audit_events WHERE target = $1",
            [`notification:${id}`],
          )
        ).rows,
      );

    const mailOrg = async (label: string) => {
      const made = await org(label, null);
      await laneChannel(db, made.tenant, "email");
      const admin = await laneAdmin(db, made, label);
      await laneSender(db, made.tenant, {
        fromEmail: `ops-${label.toLowerCase()}-${made.tenant.slice(0, 8)}@example.test`,
        fromName: `Operations ${label}`,
        sealedKey: encryptResendApiKey(
          `re_${label.toLowerCase()}_${randomUUID().slice(0, 8)}`,
        ),
      });

      return { ...made, admin };
    };

    beforeAll(async () => {
      await db.connect();
      vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
      vi.stubEnv("EVE_DISCORD_WEBHOOK_URL", WEBHOOK);
      vi.stubGlobal("fetch", sweepRequest);
    });

    afterEach(() => {
      http.calls.length = 0;
      http.faults.clear();
      http.status = 200;
      consults.calls.length = 0;
      consults.refused.clear();
      vi.useRealTimers();

      if (transportFailures.length > 0) {
        throw new AggregateError(
          transportFailures.splice(0),
          "Unexpected notification traffic",
        );
      }
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();

      try {
        await removeLaneOrgs(db, orgs);
      } finally {
        await db.end();
      }
    });

    const mailsSent = () =>
      http.calls.filter((call) =>
        call.url.startsWith("https://api.resend.com/"),
      );

    it("the configured organization's Discord record goes out on the webhook, each organization's email ends as a recorded failure and nothing is mailed although both organizations have connected a mail account of their own, each session and audit row is stored in the record's organization; an organization with no enabled channel gets nothing and its records, more than the list holds, do not hold up the others; a record past its deadline is never sent", async () => {
      const a = await org("Sweep A", { maxAttempts: 3 });
      vi.stubEnv("EVE_GITHUB_TENANT_ID", a.tenant);
      const mailA = await mailOrg("MailA");
      const mailB = await mailOrg("MailB");
      const off = await org("Sweep off", { enabled: true, paused: true });
      const old = await org("Sweep old");

      try {
        const offRecords: string[] = [];

        for (let i = 0; i < 51; i += 1) {
          offRecords.push(
            await laneRecord(db, off.tenant, { nextIn: -3600 - i }),
          );
        }

        const pastDeadline = await laneRecord(db, old.tenant, {
          createdIn: -8 * 3600,
          nextIn: -7 * 3600,
          deliveryIn: -2 * 3600,
        });

        const aRecord = await laneRecord(db, a.tenant, { nextIn: -30 });

        const aMail = await laneRecord(db, mailA.tenant, {
          channel: "email",
          recipientProfileId: mailA.admin.profile,
          nextIn: -25,
        });

        const bMail = await laneRecord(db, mailB.tenant, {
          channel: "email",
          recipientProfileId: mailB.admin.profile,
          nextIn: -20,
        });

        const result = await runEveNotificationSweep();

        expect(result.claimed).toBeGreaterThanOrEqual(3);

        const discord = http.calls.filter((call) =>
          call.url.startsWith(WEBHOOK),
        );

        expect(discord).toHaveLength(1);
        const discordMessageId: unknown = expect.stringMatching(/^discord-/u);

        await expect(laneRow(db, aRecord)).resolves.toMatchObject({
          status: "delivered",
          provider_message_id: discordMessageId,
        });

        expect(mailsSent()).toEqual([]);

        for (const [side, id] of [
          [mailA, aMail],
          [mailB, bMail],
        ] as const) {
          await expect(laneRow(db, id)).resolves.toMatchObject({
            status: "terminal_failed",
            provider_response_class: "configuration_error",
            last_error_code: "platform_sender_unavailable",
            provider_message_id: null,
            lease_token: null,
          });
          await expect(auditOutcomes(id)).resolves.toEqual([
            {
              tenant_id: side.tenant,
              action: "notification.delivery_failed",
              error_code: "platform_sender_unavailable",
              reason: null,
            },
          ]);
        }

        for (const [side, id, status] of [
          [a, aRecord, "delivered"],
          [mailA, aMail, "terminal_failed"],
          [mailB, bMail, "terminal_failed"],
        ] as const) {
          await expect(laneAttempts(db, id)).resolves.toEqual([
            { tenant_id: side.tenant, attempt_number: 1, status },
          ]);
          await expect(sessionOrg(id)).resolves.toBe(side.tenant);
          await expect(auditOrgs(id)).resolves.toEqual([side.tenant]);
        }

        for (const id of [...offRecords, pastDeadline]) {
          await expect(laneRow(db, id)).resolves.toMatchObject({
            status: "pending",
            lease_token: null,
            attempt_count: 0,
          });
          await expect(sessionOrg(id)).resolves.toBeUndefined();
        }
      } finally {
        await pauseLaneOrgs(db, [a, mailA, mailB, off, old]);
      }
    });

    it("AL-2910: a notice already queued for someone who is no longer a platform operator, no longer an administrator of the organization, or has switched notices off is cancelled as ineligible before any policy is asked, and audited as suppressed in its organization", async () => {
      const left = await mailOrg("Left");
      const demoted = await mailOrg("Demoted");
      const quiet = await mailOrg("Quiet");
      const sides = [left, demoted, quiet];
      vi.stubEnv("EVE_GITHUB_TENANT_ID", left.tenant);

      try {
        const ids: string[] = [];

        for (const side of sides) {
          ids.push(
            await laneRecord(db, side.tenant, {
              channel: "email",
              recipientProfileId: side.admin.profile,
              nextIn: -20,
            }),
          );
        }

        await db.query(
          "DELETE FROM authz.platform_operators WHERE user_id = $1",
          [left.admin.profile],
        );
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE user_id = $1",
          [demoted.admin.profile],
        );
        await db.query(
          "UPDATE public.eve_notification_recipient_configs SET enabled = false WHERE profile_id = $1",
          [quiet.admin.profile],
        );

        await runEveNotificationSweep();

        for (const [index, id] of ids.entries()) {
          await expect(laneRow(db, id)).resolves.toMatchObject({
            status: "cancelled",
            provider_response_class: "recipient_ineligible",
            provider_message_id: null,
            lease_token: null,
          });
          await expect(auditOutcomes(id)).resolves.toEqual([
            {
              tenant_id: sides[index]?.tenant,
              action: "notification.delivery_suppressed",
              error_code: null,
              reason: "recipient_ineligible",
            },
          ]);
        }

        expect(
          consults.calls.filter((call) =>
            sides.some((side) => side.tenant === call.tenantId),
          ),
        ).toEqual([]);
        expect(mailsSent()).toEqual([]);
      } finally {
        await pauseLaneOrgs(db, sides);
      }
    });

    it("item 2: a claim that fails after an earlier one succeeded: the earlier record is delivered, the failed one is left as it was to be listed again, and the sweep reports the failure", async () => {
      const a = await org("Sweep fault");
      vi.stubEnv("EVE_GITHUB_TENANT_ID", a.tenant);

      try {
        const first = await laneRecord(db, a.tenant, { nextIn: -40 });
        const faulty = await laneRecord(db, a.tenant, { nextIn: -30 });
        http.faults.add(faulty);

        const result = await runEveNotificationSweep();

        expect(result.failed).toBeGreaterThanOrEqual(1);
        await expect(laneRow(db, first)).resolves.toMatchObject({
          status: "delivered",
        });
        await expect(laneRow(db, faulty)).resolves.toMatchObject({
          status: "pending",
          lease_token: null,
          attempt_count: 0,
        });
      } finally {
        await pauseLaneOrgs(db, [a]);
      }
    });

    it("item 3: two organizations with Discord enabled: only the one EVE_GITHUB_TENANT_ID names is posted; the other's record ends as a terminal failure whose reason names no content, is audited in its organization, and is not listed again", async () => {
      const a = await org("Discord own");
      const b = await org("Discord other");
      vi.stubEnv("EVE_GITHUB_TENANT_ID", a.tenant);

      try {
        const own = await laneRecord(db, a.tenant, { nextIn: -50 });
        const foreign = await laneRecord(db, b.tenant, { nextIn: -45 });

        await runEveNotificationSweep();

        const posts = http.calls.filter((call) => call.url.startsWith(WEBHOOK));
        expect(posts).toHaveLength(1);
        await expect(laneRow(db, own)).resolves.toMatchObject({
          status: "delivered",
        });
        await expect(laneRow(db, foreign)).resolves.toMatchObject({
          status: "terminal_failed",
          last_error_code: "discord_channel_of_another_organization",
          provider_response_class: "configuration_error",
          provider_message_id: null,
          lease_token: null,
        });
        await expect(laneAttempts(db, foreign)).resolves.toEqual([
          { tenant_id: b.tenant, attempt_number: 1, status: "terminal_failed" },
        ]);

        const audits = readRows(
          (
            await db.query(
              "SELECT tenant_id, action, to_jsonb(e)::text AS written FROM public.eve_audit_events AS e WHERE target = $1",
              [`notification:${foreign}`],
            )
          ).rows,
        );

        expect(audits.map((row) => [row.tenant_id, row.action])).toEqual([
          [b.tenant, "notification.delivery_failed"],
        ]);
        expect(readRow(audits[0]).written).not.toContain("workflow:");
        expect(readRow(audits[0]).written).not.toContain(
          "deterministic checks",
        );

        http.calls.length = 0;
        await runEveNotificationSweep();
        expect(http.calls).toEqual([]);
        await expect(laneAttempts(db, foreign)).resolves.toHaveLength(1);
      } finally {
        await pauseLaneOrgs(db, [a, b]);
      }
    });

    it("item 5: with the worker's clock an hour ahead or behind, the sweep sends the same records, and a failed send's next attempt is set on the database's clock", async () => {
      const a = await org("Sweep clock");
      vi.stubEnv("EVE_GITHUB_TENANT_ID", a.tenant);

      const sweepAt = async (offset: number) => {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + offset });

        try {
          return await runEveNotificationSweep();
        } finally {
          vi.useRealTimers();
        }
      };

      try {
        for (const offset of [3_600_000, -3_600_000]) {
          const soon = await laneRecord(db, a.tenant, {
            nextIn: -30,
            deliveryIn: 1800,
          });

          await sweepAt(offset);
          await expect(laneRow(db, soon)).resolves.toMatchObject({
            status: "delivered",
          });

          http.status = 500;

          const failing = await laneRecord(db, a.tenant, {
            nextIn: -30,
            deliveryIn: 1800,
          });

          await sweepAt(offset);
          http.status = 200;
          await expect(laneRow(db, failing)).resolves.toMatchObject({
            status: "retryable_failed",
            attempt_count: 1,
          });

          const lag = Number(
            readRow(
              (
                await db.query(
                  "SELECT extract(epoch FROM next_attempt_at - clock_timestamp()) AS s FROM public.eve_notification_records WHERE id = $1",
                  [failing],
                )
              ).rows[0],
            ).s,
          );

          expect(lag).toBeGreaterThan(50);
          expect(lag).toBeLessThanOrEqual(60);
        }
      } finally {
        await pauseLaneOrgs(db, [a]);
      }
    });

    it("late item 12: the policy consult for a due record is made under that record's own organization, session and actor, an email ends before any policy is asked, and a refusal for one organization stops only that organization's record", async () => {
      const a = await org("Consult own");
      vi.stubEnv("EVE_GITHUB_TENANT_ID", a.tenant);
      const b = await mailOrg("ConsultB");

      try {
        const aRecord = await laneRecord(db, a.tenant, { nextIn: -40 });

        const bRecord = await laneRecord(db, b.tenant, {
          channel: "email",
          recipientProfileId: b.admin.profile,
          nextIn: -35,
        });

        consults.refused.add(a.tenant);

        await runEveNotificationSweep();

        const owners = new Map([
          [aRecord, a.tenant],
          [bRecord, b.tenant],
        ]);

        const mine = consults.calls.filter((call) => {
          const id = call.targetKey.split(":")[1];

          return id !== undefined && owners.has(id);
        });

        expect(mine.map((call) => call.targetKey)).toEqual([
          `eve_notification:${aRecord}:1`,
        ]);

        for (const call of mine) {
          const id = readText(call.targetKey.split(":")[1]);
          expect(call.tenantId).toBe(owners.get(id));
          expect(call.sessionId).toBe(`notification:${id}:1`);

          const owner = readRows(
            (
              await db.query(
                "SELECT tenant_id, owner_actor_id FROM public.eve_session_ownership WHERE session_id = $1",
                [call.sessionId],
              )
            ).rows,
          )[0];

          expect(owner).toEqual({
            tenant_id: owners.get(id),
            owner_actor_id: call.actorId,
          });
        }

        await expect(laneRow(db, aRecord)).resolves.toMatchObject({
          status: "suppressed",
          last_error_code: "budget_exhausted",
          provider_response_class: "policy_denied",
          provider_message_id: null,
          lease_token: null,
        });
        await expect(laneRow(db, bRecord)).resolves.toMatchObject({
          status: "terminal_failed",
          last_error_code: "platform_sender_unavailable",
        });
        expect(mailsSent()).toEqual([]);
        expect(
          http.calls.filter((call) => call.url.startsWith(WEBHOOK)),
        ).toEqual([]);
      } finally {
        await pauseLaneOrgs(db, [a, b]);
      }
    });

    it("late item 12: organizations take turns through the sweep: an organization whose eligible backlog is larger than the page does not hold up another organization's newer record", async () => {
      const big = await org("Backlog big");
      vi.stubEnv("EVE_GITHUB_TENANT_ID", big.tenant);
      const small = await mailOrg("Backlogsmall");

      try {
        const backlog: string[] = [];

        for (let i = 0; i < 51; i += 1) {
          backlog.push(await laneRecord(db, big.tenant, { nextIn: -3600 - i }));
        }

        const newer = await laneRecord(db, small.tenant, {
          channel: "email",
          recipientProfileId: small.admin.profile,
          nextIn: -10,
        });

        const result = await runEveNotificationSweep();

        expect(result.claimed).toBe(50);
        await expect(laneRow(db, newer)).resolves.toMatchObject({
          status: "terminal_failed",
          attempt_count: 1,
        });

        const states = (
          await db.query<{ status: string; n: number }>(
            "SELECT status, count(*)::int AS n FROM public.eve_notification_records WHERE id = ANY($1::uuid[]) GROUP BY status",
            [backlog],
          )
        ).rows;

        const pending = states.find((row) => row.status === "pending")?.n ?? 0;

        const delivered =
          states.find((row) => row.status === "delivered")?.n ?? 0;

        expect(pending).toBeGreaterThanOrEqual(2);
        expect(delivered).toBeGreaterThanOrEqual(1);
        expect(delivered + pending).toBe(51);
      } finally {
        await pauseLaneOrgs(db, [big, small]);
      }
    });

    it("late item 11: the hourly limit of 120 deliveries (operator-notifications) is kept per organization: an organization that has used its hour is paused while another organization is still allowed", async () => {
      const spent = await org("Hour spent");
      const fresh = await org("Hour fresh");
      const actor = "eve-notification-delivery";

      const consult = async (tenant: string) => {
        const session = `notification:${randomUUID()}:1`;
        await db.query(
          "INSERT INTO public.eve_session_ownership (session_id, tenant_id, owner_actor_id, identity_mode, initiator_type, initiator_id) VALUES ($1, $2, $3, 'service', 'schedule', $1)",
          [session, tenant, actor],
        );

        return readRow(
          readRow(
            (
              await db.query(
                "SELECT public.consult_eve_runtime_budget_policy('engineering.notification.deliver', $1, gen_random_uuid(), gen_random_uuid(), $2, $3, $4) AS res",
                [`eve_notification:${randomUUID()}:1`, session, actor, tenant],
              )
            ).rows[0],
          ).res,
        );
      };

      await db.query("BEGIN");

      try {
        await db.query(
          "UPDATE public.eve_governance_state SET release_enabled = true, emergency_off = false, policy_status = 'ready' WHERE id = 'global'",
        );
        await expect(consult(spent.tenant)).resolves.toMatchObject({
          decision: "allow",
        });
        await db.query(
          `UPDATE public.eve_budget_usage_windows AS u
              SET used_requests = b.max_requests
             FROM public.eve_operational_budgets AS b
            WHERE u.budget_id = b.id
              AND b.scope_type = 'expensive_feature'
              AND b.scope_id = 'operator-notifications'
              AND u.tenant_id = $1`,
          [spent.tenant],
        );
        await expect(consult(spent.tenant)).resolves.toMatchObject({
          decision: "pause",
          reason: "budget_exhausted",
        });
        await expect(consult(fresh.tenant)).resolves.toMatchObject({
          decision: "allow",
          reason: "operational_policy_allowed",
        });
        await expect(consult(spent.tenant)).resolves.toMatchObject({
          decision: "pause",
          reason: "budget_exhausted",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("without EVE_GITHUB_TENANT_ID the sweep stays off and claims nothing", async () => {
      const w = await laneOrg(db, "Sweep switch");
      orgs.push(w);
      const saved = process.env.EVE_GITHUB_TENANT_ID;

      try {
        const id = await laneRecord(db, w.tenant);
        delete process.env.EVE_GITHUB_TENANT_ID;
        await expect(runEveNotificationSweep()).rejects.toThrow(
          "Eve notification tenant configuration is unavailable.",
        );
        await expect(laneRow(db, id)).resolves.toMatchObject({
          status: "pending",
          lease_token: null,
        });
      } finally {
        process.env.EVE_GITHUB_TENANT_ID = saved;
        await pauseLaneOrgs(db, [w]);
      }
    });
  },
);
