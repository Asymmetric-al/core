import type { PeopleCorrection } from "./people-reversal";
import { isWorking } from "./reversal-families";
import type { InterruptCode } from "./reversal-job-records";
import { interruptReversal, REFUSED, STOPPED_AS } from "./reversal-steps";
import type { ReversalPart, ReversalStep } from "./reversal-steps";

type People = Pick<PeopleCorrection, "works"> | undefined;

async function interruptionNow(
  { actingPerson: { tenantId }, hindranceNow }: ReversalStep,
  people: People,
): Promise<InterruptCode | undefined> {
  const hindrance = await hindranceNow();

  if (hindrance === undefined) {
    return (await isWorking(people, { tenantId }))
      ? undefined
      : "owner_unavailable";
  }

  return hindrance === "authority_unknown" ? "owner_unavailable" : hindrance;
}

async function takeTurn(
  step: ReversalStep,
  people: People,
): Promise<ReversalPart | "started"> {
  const { records } = step;
  const code = await interruptionNow(step, people);

  if (code !== undefined) {
    return await interruptReversal(records, code);
  }

  const answer = await records.start();

  switch (answer?.outcome) {
    case "started": {
      return "started";
    }

    case "waiting":
    case "busy": {
      return { paused: true };
    }

    case "stopped": {
      return { stopped: STOPPED_AS[answer.code] };
    }

    case "replay":
    case "replaced":
    case undefined: {
      return REFUSED;
    }

    default: {
      throw new Error("unexpected_failure", {
        cause: answer satisfies never,
      });
    }
  }
}

async function apply({ records }: ReversalStep): Promise<ReversalPart> {
  const answer = await records.apply();

  switch (answer?.outcome) {
    case "recorded":
    case "replayed": {
      const { processed, applied, skipped, ended, has_next } = answer;

      return {
        result: { processed, applied, skipped, ended },
        hasNext: has_next,
      };
    }

    case "paused": {
      return { paused: true };
    }

    case "stopped": {
      return { stopped: STOPPED_AS[answer.code] };
    }

    case undefined: {
      return REFUSED;
    }

    default: {
      throw new Error("unexpected_failure", {
        cause: answer satisfies never,
      });
    }
  }
}

export async function runBatch(
  step: ReversalStep,
  people: People,
): Promise<ReversalPart> {
  const turn = await step.underLease(async () => await takeTurn(step, people));

  if (turn !== "started") {
    return turn;
  }

  await step.renew();

  return await step.underLease(async () => await apply(step));
}
