import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { administrator, rpcFetch } from "./admin/organization-funds-fixture";

const ENTITY = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const CASE = "33333333-3333-4333-8333-333333333333";

const checked = {
  outcome: "checked",
  complete: true,
  opened: [],
  cleared: 0,
  rebuilt: false,
  repairable: [],
};

const ran = async (
  answer: (name: string, entity: string | null, turn: number) => JsonObject,
) => {
  const asked: string[] = [];

  const worker = createFieldAccountOperationsService.forWorker(
    async (name, args) => {
      if (name === "due_field_account_integrity_checks") {
        return {
          data: [ENTITY, OTHER].map((id) => ({
            legal_entity_id: id,
            currency: "usd",
          })),
          error: null,
        };
      }

      const entity =
        "p_legal_entity_id" in args ? args.p_legal_entity_id : null;

      asked.push(`${name.split("_")[0]} ${entity === ENTITY ? 1 : 2}`);

      return { data: answer(name, entity, asked.length), error: null };
    },
  );

  return { asked, report: await worker.checkDueAccounts(() => true) };
};

describe("AL-1150: what the worker does with the answer of a check", () => {
  it("checks once more after its figures were made again, and never a third time", async () => {
    await expect(
      ran((_name, entity) => ({ ...checked, rebuilt: entity === ENTITY })),
    ).resolves.toEqual({
      asked: ["check 1", "check 1", "check 2"],
      report: { opened: [], failures: [], left: 0 },
    });
  });

  it("leaves a scope that somebody else is checking or that has not started", async () => {
    await expect(
      ran((_name, entity) =>
        entity === ENTITY ? { outcome: "busy" } : { outcome: "not_started" },
      ),
    ).resolves.toEqual({
      asked: ["check 1", "check 2"],
      report: { opened: [], failures: [], left: 0 },
    });
  });

  it("does not repair or check again when a repair is refused", async () => {
    await expect(
      ran((name) =>
        name === "check_field_account_integrity"
          ? { ...checked, repairable: [CASE] }
          : { outcome: "blocked", reason: "gift_busy" },
      ),
    ).resolves.toEqual({
      asked: ["check 1", "repair 1", "check 2", "repair 2"],
      report: { opened: [], failures: [], left: 0 },
    });
  });

  it("keeps the cases it opened when a call runs out of time, and counts the scope as left", async () => {
    await expect(
      ran((_name, _entity, turn) => {
        if (turn === 2) {
          throw new Error("deadline_passed");
        }

        return {
          ...checked,
          opened: [{ id: CASE, cause: "gift_not_counted" }],
          repairable: [CASE],
        };
      }),
    ).resolves.toEqual({
      asked: ["check 1", "repair 1"],
      report: {
        opened: [{ id: CASE, cause: "gift_not_counted" }],
        failures: ["unfinished"],
        left: 2,
      },
    });
  });

  it("counts an answer that it can't read as a failure, and a cause that it doesn't know as unknown", async () => {
    await expect(
      ran((_name, entity) =>
        entity === ENTITY
          ? { outcome: "surprise" }
          : { ...checked, opened: [{ id: CASE, cause: "of_a_later_version" }] },
      ),
    ).resolves.toEqual({
      asked: ["check 1", "check 2"],
      report: {
        opened: [{ id: CASE, cause: "unknown" }],
        failures: ["unavailable"],
        left: 0,
      },
    });
  });
});

describe("AL-1150: which command ID starts a repair", () => {
  it("sends every ID that the database can store, and nothing for any other", async () => {
    const sent: unknown[] = [];

    const service = createFieldAccountOperationsService(
      { tenantId: administrator.tenantId, correlationId: randomUUID() },
      createClient<Database>("http://database.test", "fixture", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            "x-asym-tenant": administrator.tenantId,
            "x-asym-assignment": administrator.assignmentId,
          },
          fetch: rpcFetch(administrator, async (name, args: JsonObject) => {
            sent.push([name, args.p_command_id]);

            return { data: { outcome: "not_found" }, error: null };
          }),
        },
      }),
    );

    const answers: string[] = [];

    for (const commandId of [
      "00000000-0000-0000-0000-000000000001",
      "00000000-0000-0000-0000-00000000000",
      "command-1",
    ]) {
      const { outcome } = await service.repairIntegrityCase({
        caseId: CASE,
        expectedVersion: 1,
        commandId,
      });

      answers.push(outcome);
    }

    expect({ answers, sent }).toEqual({
      answers: ["not_permitted_or_not_found", "invalid", "invalid"],
      sent: [
        [
          "repair_field_account_integrity_case",
          "00000000-0000-0000-0000-000000000001",
        ],
      ],
    });
  });
});
