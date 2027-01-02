import type { Database } from "@asym/database/types";
import { z } from "zod";

export type FieldAccountWorkerCommand =
  | "due_field_account_gifts"
  | "settle_due_field_account_gift"
  | "due_field_account_integrity_checks"
  | "check_field_account_integrity"
  | "repair_due_field_account_integrity_case";

export type WorkerCall<Name extends FieldAccountWorkerCommand> = (
  name: Name,
  args: Database["public"]["Functions"][Name]["Args"],
) => Promise<{ data: unknown; error: object | null }>;

const dueGifts = z.array(z.strictObject({ gift_id: z.guid() })).max(100);

const settleAnswer = z.strictObject({ outcome: z.string() }).nullable();

function isSettlementFailure(result: { data: unknown; error: object | null }) {
  if (result.error) {
    return true;
  }

  const parsed = settleAnswer.safeParse(result.data);

  return !parsed.success || parsed.data?.outcome === "error";
}

export class UnfinishedGiftRecoveryError extends Error {
  readonly failures: number;

  constructor(failures: number, cause: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : "field_account_recovery_unfinished",
      { cause },
    );
    this.name = "UnfinishedGiftRecoveryError";
    this.failures = failures;
  }
}

export function giftRecovery(
  call: WorkerCall<"due_field_account_gifts"> &
    WorkerCall<"settle_due_field_account_gift">,
  hasTime: () => boolean = () => true,
) {
  return {
    async settleDueGifts() {
      const tried = new Set<string>();
      let answered = 0;
      let failures = 0;

      const settleNextPage = async () => {
        const listed = await call("due_field_account_gifts", { p_limit: 100 });
        const gifts = dueGifts.safeParse(listed.data);

        if (listed.error || !gifts.success) {
          throw new Error("field_account_scan_failed");
        }

        const fresh = gifts.data.filter(({ gift_id }) => !tried.has(gift_id));

        for (const { gift_id } of fresh) {
          if (!hasTime()) {
            break;
          }

          tried.add(gift_id);

          const result = await call("settle_due_field_account_gift", {
            p_gift_id: gift_id,
          });

          answered += 1;

          if (isSettlementFailure(result)) {
            failures += 1;
          }
        }

        return fresh.length > 0;
      };

      try {
        let more = hasTime();

        while (more) {
          more = (await settleNextPage()) && hasTime();
        }
      } catch (error) {
        if (hasTime() || answered === 0) {
          throw new UnfinishedGiftRecoveryError(failures, error);
        }
      }

      return { failures };
    },
  };
}
