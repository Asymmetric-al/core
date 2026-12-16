import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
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
} from "./notification-lane-harness";
import type { LaneOrg } from "./notification-lane-harness";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { runEveNotificationSweep } from "../../../../packages/eve-runtime/src/notifications/sweep";
import { readRow, readRows, readText } from "./postgres-result";

function isText(value: unknown): value is string {
  return typeof value === "string";
}

const WEBHOOK = "https://discord.com/api/webhooks/2681/lane-sweep-token";

type Call = {
  url: string;
  authorization: string | null;
  body: ReturnType<typeof readRow>;
};

const http = vi.hoisted(() => ({
  calls: [] as Call[],
  faults: new Set<string>(),
  status: 200,
}));

vi.mock("@asym/database/supabase/admin", async () => {
  const harness = await import("./wp8b-3-p3-harness");

  return {
    getAdminClient: () => {
      const client = harness.serviceClient(
        process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "",
      );

      return {
        client: {
          ...client,
          rpc: async (
            name: string,
            params: NonNullable<Parameters<typeof client.rpc>[1]> = {},
          ) =>
            name === "claim_eve_notification_record" &&
            http.faults.has(String(params.p_notification_id))
              ? {
                  data: null,
                  error: { message: "connection reset by peer" },
                }
              : await client.rpc(name, params),
        },
        error: null,
      };
    },
  };
});

vi.mock("@asym/api/eve/governance", () => ({
  loadEveGovernanceSnapshot: vi.fn(async () => ({
    source: "persisted",
    releaseEnabled: true,
    emergencyOff: false,
    killSwitchState: {
      all_automation: false,
      active_runs: false,
      github_actions: false,
      production_writes: false,
      sandbox_networking: false,
      dynamic_workflows: false,
      model_policy_changes: false,
      force_approval: false,
    },
    policyStatus: "ready",
    stateVersion: 7,
    updatedAt: new Date().toISOString(),
  })),
}));

const consults = vi.hoisted(() => ({
  calls: [] as {
    actorId: string;
    sessionId: string;
    targetKey: string;
    tenantId: string;
  }[],
  refused: new Set<string>(),
}));

vi.mock("@asym/api/eve/approval-budget", () => ({
  executeEveRuntimePolicyConsult: vi.fn(
    async (input: {
      identity: { actorId: string; tenantId: string };
      sessionId: string;
      targetKey: string;
    }) => {
      consults.calls.push({
        actorId: input.identity.actorId,
        sessionId: input.sessionId,
        targetKey: input.targetKey,
        tenantId: input.identity.tenantId,
      });
      const refused = consults.refused.has(input.identity.tenantId);

      return {
        actionId: "engineering.notification.deliver",
        decision: refused ? "pause" : "allow",
        reason: refused ? "budget_exhausted" : "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      };
    },
  ),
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

    const mailOrg = async (label: string) => {
      const made = await org(label, null);
      await laneChannel(db, made.tenant, "email");
      const admin = await laneAdmin(db, made, label);
      const key = `re_${label.toLowerCase()}_${randomUUID().slice(0, 8)}`;
      const fromEmail = `ops-${label.toLowerCase()}-${made.tenant.slice(0, 8)}@example.test`;
      await laneSender(db, made.tenant, {
        fromEmail,
        fromName: `Operations ${label}`,
        sealedKey: encryptResendApiKey(key),
      });

      return { ...made, admin, key, fromEmail };
    };

    beforeAll(async () => {
      await db.connect();
      vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
      vi.stubEnv("EVE_DISCORD_WEBHOOK_URL", WEBHOOK);
      vi.stubGlobal("fetch", vi.fn(provider));
    });

    afterEach(() => {
      http.calls.length = 0;
      http.faults.clear();
      http.status = 200;
      consults.calls.length = 0;
      consults.refused.clear();
      vi.useRealTimers();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await removeLaneOrgs(db, orgs).catch(() => undefined);
      await db.end();
    });

    it("the configured organization's Discord record goes out on the webhook, each organization's email goes out with its own sender, key and recipient, each session and audit row is stored in the record's organization; an organization with no enabled channel gets nothing and its records, more than the list holds, do not hold up the others; a record past its deadline is never sent", async () => {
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

        const mails = http.calls.filter((call) =>
          call.url.startsWith("https://api.resend.com/"),
        );

        expect(mails).toHaveLength(2);

        for (const side of [mailA, mailB]) {
          const sent = mails.filter(
            (call) => call.authorization === `Bearer ${side.key}`,
          );

          expect(sent).toHaveLength(1);
          const [delivery] = sent;
          assert.isDefined(delivery);
          const { from, to } = delivery.body;
          expect(String(from)).toContain(side.fromEmail);

          if (!Array.isArray(to) || !to.every(isText)) {
            throw new TypeError("Expected recipient addresses");
          }

          expect(to).toHaveLength(1);
          expect(to[0]).toContain(side.admin.email);
        }

        for (const [side, id] of [
          [a, aRecord],
          [mailA, aMail],
          [mailB, bMail],
        ] as const) {
          await expect(laneRow(db, id)).resolves.toMatchObject({
            status: "delivered",
          });
          await expect(laneAttempts(db, id)).resolves.toEqual([
            { tenant_id: side.tenant, attempt_number: 1, status: "delivered" },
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

    it("late item 12: the policy consult for each due record is made under that record's own organization, session and actor, and a refusal for one organization stops only that organization's record", async () => {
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

        consults.refused.add(b.tenant);

        await runEveNotificationSweep();

        const owners = new Map([
          [aRecord, a.tenant],
          [bRecord, b.tenant],
        ]);

        const mine = consults.calls.filter((call) => {
          const id = call.targetKey.split(":")[1];

          return id !== undefined && owners.has(id);
        });

        expect(mine.map((call) => call.targetKey).sort()).toEqual(
          [
            `eve_notification:${aRecord}:1`,
            `eve_notification:${bRecord}:1`,
          ].sort(),
        );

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
          status: "delivered",
        });
        await expect(laneRow(db, bRecord)).resolves.toMatchObject({
          status: "suppressed",
          last_error_code: "budget_exhausted",
          provider_response_class: "policy_denied",
          provider_message_id: null,
          lease_token: null,
        });
        expect(
          http.calls.filter((call) =>
            call.url.startsWith("https://api.resend.com/"),
          ),
        ).toEqual([]);
        expect(
          http.calls.filter((call) => call.url.startsWith(WEBHOOK)),
        ).toHaveLength(1);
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
          status: "delivered",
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
