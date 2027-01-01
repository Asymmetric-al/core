import type { Json } from "@asym/database/types";
import { z } from "zod";

interface StoreAnswer {
  data: Json | undefined;
  error: { code: string; message: string } | null;
}

export interface ContractStore {
  due: (limit: number, signal: AbortSignal) => Promise<StoreAnswer>;
  check: (legalEntityId: string, signal: AbortSignal) => Promise<StoreAnswer>;
}

export const CHECK_BUDGET_MS = 45_000;

const CALL_DEADLINE_MS = 10_000;

const ENTITIES_PER_RUN = 500;

const LOCK_NOT_AVAILABLE = "55P03";

const ENVIRONMENT_NOT_MARKED = "environment_not_marked";

const ANSWER_UNKNOWN = "answer_unknown";

const DATABASE_CODE = /^[0-9A-Z]{5}$/u;

const RULE_NAME = /^(?:rule|rows):[a-z0-9_.]+$/u;

const dueSchema = z
  .array(z.object({ legal_entity_id: z.guid() }))
  .max(ENTITIES_PER_RUN);

const checkedSchema = z.object({
  recorded: z.boolean(),
  gifts: z.number().int().min(0),
  faults: z.array(z.string().regex(RULE_NAME)),
});

const answerSchema = z.discriminatedUnion("outcome", [
  checkedSchema.extend({ outcome: z.literal("ready"), faults: z.tuple([]) }),
  checkedSchema.extend({ outcome: z.enum(["fault_found", "withdrawn"]) }),
  z.object({ outcome: z.literal("unknown_anchor") }),
]);

function codeOf({ code, message }: { code: string; message: string }) {
  if (message === ENVIRONMENT_NOT_MARKED) {
    return ENVIRONMENT_NOT_MARKED;
  }

  if (DATABASE_CODE.test(code)) {
    return code;
  }

  return code ? "api_refused" : "no_answer";
}

export async function checkPostedGifts(
  store: ContractStore,
  now: () => number = () => performance.now(),
) {
  const deadline = now() + CHECK_BUDGET_MS;

  const signal = () => AbortSignal.timeout(CALL_DEADLINE_MS);

  const listed = await store.due(ENTITIES_PER_RUN, signal());
  const parsed = dueSchema.safeParse(listed.data);
  const due = !listed.error && parsed.success ? parsed.data : null;

  let recorded = 0;
  let unchanged = 0;
  let busy = 0;
  let left = due?.length ?? 0;
  let gifts = 0;
  const faults: { legalEntityId: string; broken: string[] }[] = [];
  const errors: { legalEntityId: string; code: string }[] = [];

  for (const { legal_entity_id: legalEntityId } of due ?? []) {
    if (deadline - now() < CALL_DEADLINE_MS) {
      break;
    }

    left -= 1;
    const { data, error } = await store.check(legalEntityId, signal());

    if (error) {
      if (error.code === LOCK_NOT_AVAILABLE) {
        busy += 1;
      } else {
        errors.push({ legalEntityId, code: codeOf(error) });
      }

      continue;
    }

    const answer = answerSchema.safeParse(data);

    if (!answer.success) {
      errors.push({ legalEntityId, code: ANSWER_UNKNOWN });
      continue;
    }

    if (answer.data.outcome === "unknown_anchor") {
      unchanged += 1;
      continue;
    }

    gifts += answer.data.gifts;
    recorded += answer.data.recorded ? 1 : 0;
    unchanged += answer.data.recorded ? 0 : 1;

    if (answer.data.outcome === "fault_found") {
      faults.push({ legalEntityId, broken: answer.data.faults });
    }
  }

  const listError = listed.error ? codeOf(listed.error) : ANSWER_UNKNOWN;

  const found =
    faults.length + errors.length > 0
      ? `faults ${faults.length}, errors ${errors.length}`
      : null;

  return {
    due: due?.length ?? 0,
    recorded,
    unchanged,
    busy,
    left,
    gifts,
    faults,
    errors,
    dueError: due ? null : listError,
    failed: due ? found : "due_unavailable",
  };
}

export type ContractRun = Awaited<ReturnType<typeof checkPostedGifts>>;
