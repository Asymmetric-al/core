import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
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
  type LaneOrg,
} from "./notification-lane-harness";
import { encryptResendApiKey } from "../../../../packages/api/src/email/crypto";
import { runEveNotificationSweep } from "../../../../packages/eve-runtime/src/notifications/sweep";

const WEBHOOK = "https://discord.com/api/webhooks/2681/lane-sweep-token";

type Call = {
  url: string;
  authorization: string | null;
  body: Record<string, unknown>;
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
          rpc: async (name: string, params: Record<string, unknown> = {}) =>
            name === "claim_eve_notification_record" &&
            http.faults.has(String(params.p_notification_id))
              ? {
                  data: null,
                  error: { message: "connection reset by peer" },
                }
              : client.rpc(name, params),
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

vi.mock("@asym/api/eve/approval-budget", () => ({
  executeEveRuntimePolicyConsult: vi.fn(async () => ({
    actionId: "engineering.notification.deliver",
    decision: "allow",
    reason: "operational_policy_allowed",
    trustZone: "engineering",
    writeClass: "operational",
  })),
}));

async function provider(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input instanceof Request ? input.url : input);
  const headers = new Headers(init?.headers);
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<
    string,
    unknown
  >;
  http.calls.push({
    url,
    authorization: headers.get("authorization"),
    body,
  });
  const id = url.startsWith("https://api.resend.com/")
    ? `re_${randomUUID()}`
    : `discord-${randomUUID()}`;
  return new Response(JSON.stringify({ id }), {
    status: http.status,
    headers: { "content-type": "application/json" },
  });
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the notification sweep serves each record under its own organization, replaced only at the providers' HTTP boundary (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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
        await db.query(
          "SELECT tenant_id FROM public.eve_session_ownership WHERE session_id = $1",
          [`notification:${id}:${attempt}`],
        )
      ).rows[0]?.tenant_id as string | undefined;
    const auditOrgs = async (id: string) =>
      (
        await db.query(
          "SELECT DISTINCT tenant_id FROM public.eve_audit_events WHERE target = $1",
          [`notification:${id}`],
        )
      ).rows.map((row) => row.tenant_id as string | null);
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
        for (let i = 0; i < 51; i += 1)
          offRecords.push(
            await laneRecord(db, off.tenant, { nextIn: -3_600 - i }),
          );
        const pastDeadline = await laneRecord(db, old.tenant, {
          createdIn: -8 * 3_600,
          nextIn: -7 * 3_600,
          deliveryIn: -2 * 3_600,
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
        expect(await laneRow(db, aRecord)).toMatchObject({
          status: "delivered",
          provider_message_id: expect.stringMatching(/^discord-/u),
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
          expect(String(sent[0]!.body.from)).toContain(side.fromEmail);
          const to = sent[0]!.body.to as string[];
          expect(to).toHaveLength(1);
          expect(to[0]).toContain(side.admin.email);
        }
        for (const [side, id] of [
          [a, aRecord],
          [mailA, aMail],
          [mailB, bMail],
        ] as const) {
          expect(await laneRow(db, id)).toMatchObject({ status: "delivered" });
          expect(await laneAttempts(db, id)).toEqual([
            { tenant_id: side.tenant, attempt_number: 1, status: "delivered" },
          ]);
          expect(await sessionOrg(id)).toBe(side.tenant);
          expect(await auditOrgs(id)).toEqual([side.tenant]);
        }
        for (const id of [...offRecords, pastDeadline]) {
          expect(await laneRow(db, id)).toMatchObject({
            status: "pending",
            lease_token: null,
            attempt_count: 0,
          });
          expect(await sessionOrg(id)).toBeUndefined();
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
        expect(await laneRow(db, first)).toMatchObject({
          status: "delivered",
        });
        expect(await laneRow(db, faulty)).toMatchObject({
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
        expect(await laneRow(db, own)).toMatchObject({ status: "delivered" });
        expect(await laneRow(db, foreign)).toMatchObject({
          status: "terminal_failed",
          last_error_code: "discord_channel_of_another_organization",
          provider_response_class: "configuration_error",
          provider_message_id: null,
          lease_token: null,
        });
        expect(await laneAttempts(db, foreign)).toEqual([
          { tenant_id: b.tenant, attempt_number: 1, status: "terminal_failed" },
        ]);
        const audits = (
          await db.query(
            "SELECT tenant_id, action, to_jsonb(e)::text AS written FROM public.eve_audit_events AS e WHERE target = $1",
            [`notification:${foreign}`],
          )
        ).rows as Array<{ tenant_id: string; action: string; written: string }>;
        expect(audits.map((row) => [row.tenant_id, row.action])).toEqual([
          [b.tenant, "notification.delivery_failed"],
        ]);
        expect(audits[0]!.written).not.toContain("workflow:");
        expect(audits[0]!.written).not.toContain("deterministic checks");

        http.calls.length = 0;
        await runEveNotificationSweep();
        expect(http.calls).toEqual([]);
        expect(await laneAttempts(db, foreign)).toHaveLength(1);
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
            deliveryIn: 1_800,
          });
          await sweepAt(offset);
          expect(await laneRow(db, soon)).toMatchObject({
            status: "delivered",
          });

          http.status = 500;
          const failing = await laneRecord(db, a.tenant, {
            nextIn: -30,
            deliveryIn: 1_800,
          });
          await sweepAt(offset);
          http.status = 200;
          expect(await laneRow(db, failing)).toMatchObject({
            status: "retryable_failed",
            attempt_count: 1,
          });
          const lag = Number(
            (
              await db.query(
                "SELECT extract(epoch FROM next_attempt_at - clock_timestamp()) AS s FROM public.eve_notification_records WHERE id = $1",
                [failing],
              )
            ).rows[0].s,
          );
          expect(lag).toBeGreaterThan(50);
          expect(lag).toBeLessThanOrEqual(60);
        }
      } finally {
        await pauseLaneOrgs(db, [a]);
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
        expect(await laneRow(db, id)).toMatchObject({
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
