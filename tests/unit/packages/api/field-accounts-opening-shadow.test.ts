import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { expect, test } from "vitest";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { administrator, rpcFetch } from "./admin/organization-funds-fixture";

async function startWith(commandId: string) {
  const sent: { name: string; commandId: unknown }[] = [];

  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": administrator.tenantId,
        "x-asym-assignment": administrator.assignmentId,
      },
      fetch: rpcFetch(administrator, async (name, args: JsonObject) => {
        sent.push({ name, commandId: args.p_command_id });

        return { data: { outcome: "stale" }, error: null };
      }),
    },
  });

  const service = createFieldAccountOperationsService(
    { tenantId: administrator.tenantId, correlationId: randomUUID() },
    database,
  );

  const answer = await service.startOpeningShadow({
    legalEntityId: randomUUID(),
    currency: "usd",
    manifestId: randomUUID(),
    expectedVersion: 0,
    commandId,
  });

  return { answer, sent };
}

test("starts a comparison with every command ID that the database can store", async () => {
  const commandId = "12191219-1219-0219-0219-121912191219";

  await expect(startWith(commandId)).resolves.toEqual({
    answer: { outcome: "stale" },
    sent: [{ name: "start_field_account_opening_shadow", commandId }],
  });
});

test("doesn't ask the database when the command ID is no ID", async () => {
  await expect(startWith("1219")).resolves.toEqual({
    answer: { outcome: "invalid" },
    sent: [],
  });
});
