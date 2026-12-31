import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { expect, test } from "vitest";

import { ownSupportAccountsAnswerSchema } from "../../../../packages/api/src/field-accounts/own-answer";
import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { fieldAccountsFor } from "../../acceptance/issue-1133/field-accounts-harness";
import { administrator, rpcFetch } from "./admin/organization-funds-fixture";

test("refuses a forged scope or an unreviewed profile before issuing an RPC", async () => {
  const { service, calls } = fieldAccountsFor(new Client(), {
    tenant: randomUUID(),
    assignment: randomUUID(),
    user: randomUUID(),
  });

  const command = {
    legalEntityId: randomUUID(),
    expectedVersion: 0,
    profile: "activity_only",
    commandId: randomUUID(),
  };

  for (const addition of [
    { tenantId: randomUUID() },
    { currency: "usd" },
    { accountId: randomUUID() },
    { startsAt: "2020-01-01" },
  ]) {
    await expect(
      service.savePublication({ ...command, ...addition }),
    ).resolves.toEqual({ outcome: "not_permitted_or_not_found" });
  }

  for (const change of [
    { profile: "plan" },
    { expectedVersion: -1 },
    { commandId: "" },
    { profile: null },
  ]) {
    await expect(
      service.savePublication({ ...command, ...change }),
    ).resolves.toEqual({ outcome: "invalid" });
  }

  expect(calls).toEqual([]);
});

test.each(["activity_only", "balance_and_activity", "hidden"])(
  "sends the choice %s as it was made and reads it back",
  async (profile) => {
    const sent: JsonObject[] = [];

    const entity = {
      id: randomUUID(),
      name: "One entity",
      version: 4,
      profile,
      effectiveAt: "2026-12-30T10:00:00Z",
    };

    const saved = { outcome: "applied", version: 4, superseded: false };

    const database = createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": administrator.tenantId,
          "x-asym-assignment": administrator.assignmentId,
        },
        fetch: rpcFetch(administrator, async (name, args: JsonObject) => {
          if (name === "read_field_account_publication") {
            return {
              data: { outcome: "found", legalEntities: [entity] },
              error: null,
            };
          }

          sent.push(args);

          return { data: saved, error: null };
        }),
      },
    });

    const service = createFieldAccountOperationsService(
      { tenantId: administrator.tenantId, correlationId: randomUUID() },
      database,
    );

    await expect(
      service.savePublication({
        legalEntityId: entity.id,
        expectedVersion: 3,
        profile,
        commandId: randomUUID(),
      }),
    ).resolves.toEqual(saved);
    expect(sent).toMatchObject([
      {
        p_legal_entity_id: entity.id,
        p_expected_version: 3,
        p_profile: profile,
      },
    ]);
    await expect(service.readPublication()).resolves.toEqual({
      outcome: "found",
      legalEntities: [entity],
    });
  },
);

test("carries exact activity without fabricating a balance or accepting private fields", () => {
  const activity = {
    kind: "gift_reversal",
    amountMinor: "-9007199254740993",
    occurredOn: "2026-12-19",
    supporter: null,
  };

  const answer = (line: unknown) => ({
    state: "found",
    observedAt: "2026-12-20T10:00:00Z",
    accounts: [
      {
        fieldAccountId: randomUUID(),
        legalEntityName: "One entity",
        currency: "usd",
        exponent: 2,
        status: "published",
        activity: [line],
      },
    ],
  });

  const valid = answer(activity);
  expect(ownSupportAccountsAnswerSchema.parse(valid)).toEqual(valid);

  for (const change of [
    { kind: "payment" },
    { amountMinor: 1.5 },
    { giftId: randomUUID() },
    { occurredOn: "2026-12-19T04:00:00Z" },
  ]) {
    expect(
      ownSupportAccountsAnswerSchema.safeParse(
        answer({ ...activity, ...change }),
      ).success,
    ).toBe(false);
  }
});
