import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  laneAttempts,
  laneOrg,
  laneRecord,
  laneRow,
  pauseLaneOrgs,
  removeLaneOrgs,
  type LaneOrg,
} from "./notification-lane-harness";
import { runEveNotificationSweep } from "../../../../packages/eve-runtime/src/notifications/sweep";

import type {
  EveNotificationChannelConfig,
  EveNotificationRecord,
} from "@asym/api/eve/notifications";

const seen = vi.hoisted(() => ({
  deliveries: [] as Array<{
    config: EveNotificationChannelConfig;
    identity: { tenantId?: string };
    record: EveNotificationRecord;
  }>,
  sessions: [] as Array<{ identity: { tenantId?: string }; sessionId: string }>,
}));

vi.mock("@asym/database/supabase/admin", async () => {
  const harness = await import("./wp8b-3-p3-harness");
  return {
    getAdminClient: () => ({
      client: harness.serviceClient(
        process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "",
      ),
      error: null,
    }),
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
  executeEveRuntimePolicyConsult: vi.fn(async () => {
    throw new Error("The provider step is replaced in this file.");
  }),
}));

vi.mock("@asym/api/eve/session-ownership", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@asym/api/eve/session-ownership")>();
  return {
    ...actual,
    claimEveSessionOwnership: vi.fn(
      async (input: { identity: { tenantId?: string }; sessionId: string }) => {
        seen.sessions.push({
          identity: input.identity,
          sessionId: input.sessionId,
        });
      },
    ),
  };
});

vi.mock("@asym/api/eve/notifications", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@asym/api/eve/notifications")>();
  return {
    ...actual,
    deliverEveNotificationRecord: vi.fn(
      async (
        input: Parameters<typeof actual.deliverEveNotificationRecord>[0],
      ) => {
        seen.deliveries.push({
          config: input.config,
          identity: input.identity as { tenantId?: string },
          record: input.record,
        });
        await actual.completeEveNotificationAttempt({
          providerMessageId: `msg-${input.record.tenantId}`,
          providerResponseClass: "accepted",
          record: input.record,
          status: "delivered",
          supabaseAdmin: input.supabaseAdmin,
        });
      },
    ),
  };
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the notification sweep serves each record under its own organization (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    const previousSwitch = process.env.EVE_GITHUB_TENANT_ID;

    beforeAll(async () => {
      await db.connect();
      process.env.EVE_GITHUB_TENANT_ID = randomUUID();
    });

    afterAll(async () => {
      if (previousSwitch === undefined) delete process.env.EVE_GITHUB_TENANT_ID;
      else process.env.EVE_GITHUB_TENANT_ID = previousSwitch;
      await removeLaneOrgs(db, orgs).catch(() => undefined);
      await db.end();
    });

    it("A's record goes out with A's channel, session and audit identity and B's with B's; an organization with no enabled channel gets nothing and its records, more than the list holds, do not hold up the others; a record past its deadline is never sent", async () => {
      const a = await laneOrg(db, "Sweep A", {
        maxAttempts: 3,
        policyVersion: 11,
      });
      const b = await laneOrg(db, "Sweep B", {
        maxAttempts: 5,
        policyVersion: 22,
      });
      const off = await laneOrg(db, "Sweep off", {
        enabled: true,
        paused: true,
      });
      const old = await laneOrg(db, "Sweep old");
      orgs.push(a, b, off, old);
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
        const bRecord = await laneRecord(db, b.tenant, { nextIn: -20 });
        const aExpired = await laneRecord(db, a.tenant, {
          createdIn: -8 * 3_600,
          nextIn: -7 * 3_600,
          deliveryIn: -1,
        });
        seen.deliveries.length = 0;
        seen.sessions.length = 0;

        const result = await runEveNotificationSweep();

        const ours = new Set([aRecord, bRecord]);
        const delivered = seen.deliveries.filter((d) => ours.has(d.record.id));
        expect(delivered).toHaveLength(2);
        expect(result.claimed).toBeGreaterThanOrEqual(2);
        for (const [org, id, maxAttempts, policyVersion] of [
          [a, aRecord, 3, 11],
          [b, bRecord, 5, 22],
        ] as const) {
          const delivery = delivered.find((d) => d.record.id === id)!;
          expect(delivery.record.tenantId).toBe(org.tenant);
          expect(delivery.config).toMatchObject({
            tenantId: org.tenant,
            channel: "discord",
            maxAttempts,
            policyVersion,
          });
          expect(delivery.identity.tenantId).toBe(org.tenant);
          const session = seen.sessions.find((s) =>
            s.sessionId.startsWith(`notification:${id}:`),
          );
          expect(session?.identity.tenantId).toBe(org.tenant);
          expect(await laneRow(db, id)).toMatchObject({
            status: "delivered",
            provider_message_id: `msg-${org.tenant}`,
          });
          expect(await laneAttempts(db, id)).toEqual([
            { tenant_id: org.tenant, attempt_number: 1, status: "delivered" },
          ]);
        }
        expect(
          seen.deliveries.filter(
            (d) =>
              d.record.tenantId === off.tenant ||
              d.record.tenantId === old.tenant ||
              d.record.id === aExpired,
          ),
        ).toEqual([]);
        for (const id of [...offRecords, pastDeadline, aExpired]) {
          expect(await laneRow(db, id)).toMatchObject({
            status: "pending",
            lease_token: null,
            attempt_count: 0,
          });
        }
        const sessionTenants = new Set(
          seen.sessions.map((s) => s.identity.tenantId),
        );
        expect(sessionTenants.has(process.env.EVE_GITHUB_TENANT_ID)).toBe(
          false,
        );
      } finally {
        await pauseLaneOrgs(db, [a, b, off, old]);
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
