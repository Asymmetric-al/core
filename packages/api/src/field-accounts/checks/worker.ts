import { z } from "zod";

import { integrityCauseSchema } from "./answer";

import type { WorkerCall } from "../gift-recovery";
import type { IntegrityCause } from "./answer";

interface AccountChecks {
  readonly opened: { readonly id: string; readonly cause: IntegrityCause }[];
  readonly failures: string[];
  left: number;
}

const dueScopes = z
  .array(z.strictObject({ legal_entity_id: z.guid(), currency: z.string() }))
  .max(100);

const checkRow = z
  .discriminatedUnion("outcome", [
    z.object({
      outcome: z.literal("checked"),
      opened: z.array(
        z.object({
          id: z.guid(),
          cause: integrityCauseSchema.catch("unknown"),
        }),
      ),
      rebuilt: z.boolean(),
      repairable: z.array(z.guid()),
    }),
    z.object({ outcome: z.literal("failed"), code: z.string() }),
    z.object({ outcome: z.enum(["busy", "not_started"]) }),
  ])
  .nullable();

const repairRow = z.object({ outcome: z.string() }).nullable();

const errorCode = z
  .object({ code: z.string().min(1) })
  .catch({ code: "unavailable" })
  .transform(({ code }) => code);

export function integrityChecks(
  call: WorkerCall<"due_field_account_integrity_checks"> &
    WorkerCall<"check_field_account_integrity"> &
    WorkerCall<"repair_due_field_account_integrity_case">,
) {
  const repair = async (
    scope: { p_legal_entity_id: string; p_currency: string },
    cases: readonly string[],
    report: AccountChecks,
  ) => {
    let added = 0;

    for (const id of cases) {
      const { data, error } = await call(
        "repair_due_field_account_integrity_case",
        { ...scope, p_case_id: id },
      );

      const row = repairRow.safeParse(data);

      if (error || !row.success) {
        report.failures.push(errorCode.parse(error));
      } else if (row.data?.outcome === "applied") {
        added += 1;
      }
    }

    return added;
  };

  const finish = async (
    scope: { p_legal_entity_id: string; p_currency: string },
    report: AccountChecks,
    hasTime: () => boolean,
  ) => {
    let proving = false;

    while (hasTime()) {
      const { data, error } = await call(
        "check_field_account_integrity",
        scope,
      );

      const row = checkRow.safeParse(data);

      if (error || !row.success) {
        report.failures.push(errorCode.parse(error));

        return true;
      }

      if (row.data?.outcome === "failed") {
        report.failures.push(row.data.code);

        return true;
      }

      if (row.data?.outcome !== "checked") {
        return true;
      }

      report.opened.push(...row.data.opened);

      const added = await repair(scope, row.data.repairable, report);

      if (added === 0 && (proving || !row.data.rebuilt)) {
        return true;
      }

      proving = added === 0;
    }

    return false;
  };

  return {
    async checkDueAccounts(hasTime: () => boolean): Promise<AccountChecks> {
      const listed = await call("due_field_account_integrity_checks", {
        p_limit: 100,
      });

      const due = dueScopes.safeParse(listed.data);

      if (listed.error || !due.success) {
        throw new Error("field_account_check_scan_failed");
      }

      const report: AccountChecks = {
        opened: [],
        failures: [],
        left: due.data.length,
      };

      try {
        for (const scope of due.data) {
          const finished = await finish(
            {
              p_legal_entity_id: scope.legal_entity_id,
              p_currency: scope.currency,
            },
            report,
            hasTime,
          );

          if (!finished) {
            break;
          }

          report.left -= 1;
        }
      } catch {
        report.failures.push("unfinished");
      }

      return report;
    },
  };
}
