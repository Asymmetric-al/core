import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { FieldAccountWorkerCommand } from "../../../../packages/api/src/field-accounts/gift-recovery";
import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { rpcFetch } from "./admin/organization-funds-fixture";
import type { Caller } from "./admin/organization-funds-fixture";

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const ENTITY_A = randomUUID();
const ASSIGNMENT_A = randomUUID();
const WORKER_A = randomUUID();
const PARTICIPANT_A = randomUUID();
const MEMBERSHIP_A = randomUUID();
const FUND_A = randomUUID();
const ACCOUNT_A = randomUUID();

const CALLER: Caller = {
  tenantId: TENANT_A,
  userId: randomUUID(),
  profileId: randomUUID(),
  email: "finance@example.test",
  assignmentId: randomUUID(),
  role: "staff",
  staffRole: "finance",
  isTenantAdmin: false,
  revision: "1",
};

type RpcResult = {
  data: unknown;
  error: {
    code: string;
    message: string;
    hint: string;
    details: string | null;
  } | null;
};

function makeService(
  handler: (name: string, args: JsonObject) => Promise<RpcResult>,
) {
  const calls: { name: string; args: JsonObject }[] = [];

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": TENANT_A,
        "x-asym-assignment": CALLER.assignmentId,
      },
      fetch: rpcFetch(CALLER, async (name, args) => {
        calls.push({ name, args });

        return await handler(name, args);
      }),
    },
  });

  const service = createFieldAccountOperationsService(
    { tenantId: TENANT_A, correlationId: randomUUID() },
    database,
  );

  return { service, calls };
}

const pgError = (code: string, message: string, hint = "") => ({
  data: null,
  error: { code, message, hint, details: null },
});

describe("AL-1141 FieldAccountOperationsService pre-enumeration scope fencing", () => {
  it("refuses forged scope keys across reads and commands before issuing any RPC", async () => {
    const { service, calls } = makeService(async () => ({
      data: null,
      error: null,
    }));

    const forgedScopeKeys: [string, JsonObject][] = [
      ["tenantId", { tenantId: TENANT_B }],
      ["organizationId", { organizationId: TENANT_B }],
      ["purpose", { purpose: "support_operations" }],
      ["accountId", { accountId: ACCOUNT_A }],
      ["sourceFamily", { sourceFamily: "giving" }],
      ["environment", { environment: "production" }],
      ["operationId", { operationId: randomUUID() }],
    ];

    for (const [label, extra] of forgedScopeKeys) {
      await expect(
        service.getDoorway({ legalEntityId: ENTITY_A, ...extra }),
        `getDoorway must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.listSupportAssignments(extra),
        `listSupportAssignments must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.createSupportAssignment({
          legalEntityId: ENTITY_A,
          label: "North Field",
          currency: "usd",
          currencyVersion: 0,
          confirmCurrency: true,
          commandId: randomUUID(),
          ...extra,
        }),
        `createSupportAssignment must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.listSupportPeople({
          supportAssignmentId: ASSIGNMENT_A,
          ...extra,
        }),
        `listSupportPeople must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.saveSupportPerson({
          action: "add",
          supportAssignmentId: ASSIGNMENT_A,
          workerId: WORKER_A,
          associate: true,
          giveAccess: false,
          commandId: randomUUID(),
          ...extra,
        }),
        `saveSupportPerson must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.listSupportSources({
          legalEntityId: ENTITY_A,
          list: "all",
          ...extra,
        }),
        `listSupportSources must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.setSupportSources({
          legalEntityId: ENTITY_A,
          supportAssignmentId: ASSIGNMENT_A,
          sources: [{ kind: "fund", id: FUND_A, version: 0 }],
          commandId: randomUUID(),
          ...extra,
        }),
        `setSupportSources must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

      await expect(
        service.savePublication({
          legalEntityId: ENTITY_A,
          expectedVersion: 0,
          profile: "activity_only",
          commandId: randomUUID(),
          ...extra,
        }),
        `savePublication must refuse forged ${label} before RPC`,
      ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });
    }

    await expect(
      service.saveSupportPerson({
        action: "add",
        supportAssignmentId: ASSIGNMENT_A,
        workerId: WORKER_A,
        membershipId: MEMBERSHIP_A,
        associate: true,
        giveAccess: false,
        commandId: randomUUID(),
      }),
      "saveSupportPerson must refuse cross-action membershipId on add",
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

    await expect(
      service.saveSupportPerson({
        action: "withdraw_access",
        supportAssignmentId: ASSIGNMENT_A,
        membershipId: MEMBERSHIP_A,
        participantId: PARTICIPANT_A,
        commandId: randomUUID(),
      }),
      "saveSupportPerson must refuse cross-action participantId on withdraw_access",
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

    await expect(
      service.listSupportSources({
        legalEntityId: ENTITY_A,
        list: "assignment",
      }),
      "listSupportSources assignment list must refuse missing supportAssignmentId",
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

    await expect(
      service.listSupportSources({
        legalEntityId: ENTITY_A,
        list: "all",
        supportAssignmentId: ASSIGNMENT_A,
      }),
      "listSupportSources all list must refuse stray supportAssignmentId",
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

    expect(calls, "zero RPC calls may occur for rejected scopes").toEqual([]);
  });

  it("distinguishes bare 42501 scope refusal from hinted verification refusal", async () => {
    const bareRefusal = makeService(async () =>
      pgError("42501", "insufficient privilege", ""),
    );

    const sessionExpired = makeService(async () =>
      pgError("42501", "Staff verification required.", "SESSION_EXPIRED"),
    );

    const createInput = {
      legalEntityId: ENTITY_A,
      label: "North Field",
      currency: "usd",
      currencyVersion: 0,
      confirmCurrency: true,
      commandId: randomUUID(),
    };

    await expect(
      bareRefusal.service.createSupportAssignment(createInput),
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

    await expect(
      sessionExpired.service.createSupportAssignment(createInput),
    ).resolves.toMatchObject({ outcome: "unavailable" });

    await expect(
      bareRefusal.service.savePublication({
        legalEntityId: ENTITY_A,
        expectedVersion: 0,
        profile: "activity_only",
        commandId: randomUUID(),
      }),
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });

    await expect(
      sessionExpired.service.savePublication({
        legalEntityId: ENTITY_A,
        expectedVersion: 0,
        profile: "activity_only",
        commandId: randomUUID(),
      }),
    ).resolves.toMatchObject({ outcome: "unavailable" });
  });
});

describe("AL-1142 FieldAccountOperationsService rollback, lost-response, and worker recovery semantics", () => {
  it.each([
    ["40001", "serialization_failure"],
    ["40P01", "deadlock_detected"],
    ["55P03", "lock_not_available"],
    ["57014", "query_canceled"],
    ["23505", "unique_violation"],
    ["22023", "invalid_parameter_value"],
    ["P0001", "raise_exception"],
  ])(
    "classifies rollback-proving SQLSTATE %s (%s) as unavailable across all four write commands",
    async (sqlState, description) => {
      const { service } = makeService(async () =>
        pgError(sqlState, description),
      );

      await expect(
        service.createSupportAssignment({
          legalEntityId: ENTITY_A,
          label: "North Field",
          currency: "usd",
          currencyVersion: 0,
          confirmCurrency: true,
          commandId: randomUUID(),
        }),
        `createSupportAssignment ${sqlState}`,
      ).resolves.toMatchObject({ outcome: "unavailable" });

      await expect(
        service.saveSupportPerson({
          action: "add",
          supportAssignmentId: ASSIGNMENT_A,
          workerId: WORKER_A,
          associate: true,
          giveAccess: false,
          commandId: randomUUID(),
        }),
        `saveSupportPerson ${sqlState}`,
      ).resolves.toMatchObject({ outcome: "unavailable" });

      await expect(
        service.setSupportSources({
          legalEntityId: ENTITY_A,
          supportAssignmentId: ASSIGNMENT_A,
          sources: [{ kind: "fund", id: FUND_A, version: 0 }],
          commandId: randomUUID(),
        }),
        `setSupportSources ${sqlState}`,
      ).resolves.toMatchObject({ outcome: "unavailable" });

      await expect(
        service.savePublication({
          legalEntityId: ENTITY_A,
          expectedVersion: 0,
          profile: "activity_only",
          commandId: randomUUID(),
        }),
        `savePublication ${sqlState}`,
      ).resolves.toMatchObject({ outcome: "unavailable" });
    },
  );

  it.each([
    ["08006", "connection_failure"],
    ["08003", "connection_does_not_exist"],
    ["53300", "too_many_connections"],
    ["PGRST000", "proxy_gateway_timeout"],
    ["", "empty_transport_error"],
  ])(
    "classifies uncertain SQLSTATE %j (%s) and malformed responses as unconfirmed across all four write commands",
    async (sqlState, description) => {
      const transportDrop = makeService(async () =>
        pgError(sqlState, description),
      );

      const malformedBody = makeService(async () => ({
        data: { outcome: "applied", truncated: true },
        error: null,
      }));

      for (const harness of [transportDrop, malformedBody]) {
        await expect(
          harness.service.createSupportAssignment({
            legalEntityId: ENTITY_A,
            label: "North Field",
            currency: "usd",
            currencyVersion: 0,
            confirmCurrency: true,
            commandId: randomUUID(),
          }),
          `createSupportAssignment ${description}`,
        ).resolves.toMatchObject({ outcome: "unconfirmed" });

        await expect(
          harness.service.saveSupportPerson({
            action: "add",
            supportAssignmentId: ASSIGNMENT_A,
            workerId: WORKER_A,
            associate: true,
            giveAccess: false,
            commandId: randomUUID(),
          }),
          `saveSupportPerson ${description}`,
        ).resolves.toMatchObject({ outcome: "unconfirmed" });

        await expect(
          harness.service.setSupportSources({
            legalEntityId: ENTITY_A,
            supportAssignmentId: ASSIGNMENT_A,
            sources: [{ kind: "fund", id: FUND_A, version: 0 }],
            commandId: randomUUID(),
          }),
          `setSupportSources ${description}`,
        ).resolves.toMatchObject({ outcome: "unconfirmed" });

        await expect(
          harness.service.savePublication({
            legalEntityId: ENTITY_A,
            expectedVersion: 0,
            profile: "activity_only",
            commandId: randomUUID(),
          }),
          `savePublication ${description}`,
        ).resolves.toMatchObject({ outcome: "unconfirmed" });
      }
    },
  );

  it("converges on exact_replay after an interrupted response and blocks changed reuse", async () => {
    const commandId = randomUUID();
    const createdAt = "2026-08-31T10:00:00Z";
    const committed = new Map<string, string>();

    const { service } = makeService(async (_name, args) => {
      const { p_command_id: id, p_label: label } = z
        .object({ p_command_id: z.string(), p_label: z.string() })
        .parse(args);

      if (!committed.has(id)) {
        committed.set(id, label);

        return pgError("08006", "connection closed after commit");
      }

      if (committed.get(id) !== label) {
        return {
          data: { outcome: "semantic_conflict", reason: "command_reused" },
          error: null,
        };
      }

      return {
        data: {
          outcome: "exact_replay",
          legal_entity_id: ENTITY_A,
          support_assignment_id: ASSIGNMENT_A,
          field_account_id: ACCOUNT_A,
          currency: "usd",
          currency_version: 1,
          created_at: createdAt,
        },
        error: null,
      };
    });

    const first = {
      legalEntityId: ENTITY_A,
      label: "Coastal Team",
      currency: "usd",
      currencyVersion: 0,
      confirmCurrency: true,
      commandId,
    };

    await expect(service.createSupportAssignment(first)).resolves.toMatchObject(
      { outcome: "unconfirmed" },
    );

    await expect(service.createSupportAssignment(first)).resolves.toEqual({
      outcome: "exact_replay",
      legalEntityId: ENTITY_A,
      supportAssignmentId: ASSIGNMENT_A,
      fieldAccountId: ACCOUNT_A,
      currency: "usd",
      currencyVersion: 1,
      createdAt,
    });

    await expect(
      service.createSupportAssignment({ ...first, label: "Changed Team" }),
    ).resolves.toEqual({
      outcome: "semantic_conflict",
      reason: "command_reused",
    });
  });

  it("isolates partial settlement failures in giftRecovery and accepts Core non-RFC-4122 gift GUIDs", async () => {
    const giftOne = "00000000-0000-0000-0000-000000000101";
    const giftTwo = "00000000-0000-0000-0000-000000000102";
    const giftThree = "00000000-0000-0000-0000-000000000103";

    const settled: string[] = [];

    const call = vi.fn(
      async (
        name: FieldAccountWorkerCommand,
        args: Database["public"]["Functions"][FieldAccountWorkerCommand]["Args"],
      ) => {
        if (name === "due_field_account_gifts") {
          return {
            data: [
              { gift_id: giftOne },
              { gift_id: giftTwo },
              { gift_id: giftThree },
            ],
            error: null,
          };
        }

        if (
          name !== "settle_due_field_account_gift" ||
          !("p_gift_id" in args)
        ) {
          throw new Error(`Unexpected gift worker command: ${name}`);
        }

        const giftId = args.p_gift_id ?? "";
        settled.push(giftId);

        if (giftId === giftTwo) {
          return { data: null, error: { code: "08006", message: "timeout" } };
        }

        return { data: { outcome: "settled" }, error: null };
      },
    );

    const worker = createFieldAccountOperationsService.forWorker(call);

    await expect(worker.settleDueGifts()).resolves.toEqual({ failures: 1 });
    expect(settled).toEqual([giftOne, giftTwo, giftThree]);

    const brokenScan = vi.fn(async () => ({
      data: [{ gift_id: "not-a-guid" }],
      error: null,
    }));

    const brokenWorker =
      createFieldAccountOperationsService.forWorker(brokenScan);

    await expect(brokenWorker.settleDueGifts()).rejects.toThrow(
      "field_account_scan_failed",
    );
    expect(brokenScan).toHaveBeenCalledOnce();
  });
});
