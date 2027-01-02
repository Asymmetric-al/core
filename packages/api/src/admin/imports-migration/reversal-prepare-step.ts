import { PASS_CODES } from "./people-reversal";
import type {
  PeopleCorrection,
  ReversalCheck,
  ReversalUnit,
} from "./people-reversal";
import type { Decision, ReversalJobRecords } from "./reversal-job-records";
import { interruptReversal, REFUSED, STOPPED_AS } from "./reversal-steps";
import type { ReversalPart, ReversalStep } from "./reversal-steps";

type Units = Extract<
  NonNullable<Awaited<ReturnType<ReversalJobRecords["read"]>>>,
  { units: object }
>["units"];

function decisionsOf(
  units: Units,
  checks: ReadonlyMap<ReversalUnit, ReversalCheck | undefined>,
): readonly Decision[] {
  return units.map((unit) => {
    const { row_number, ordinal } = unit;

    if ("code" in unit) {
      return { row_number, ordinal, code: unit.code };
    }

    const check = checks.get(unit);

    if (check?.answer === "passes") {
      return { row_number, ordinal, code: PASS_CODES[unit.target] };
    }

    if (check?.answer !== "stays") {
      throw new Error("unexpected_failure");
    }

    return { row_number, ordinal, code: check.code };
  });
}

async function hinderedNow({
  records,
  hindranceNow,
}: ReversalStep): Promise<ReversalPart | undefined> {
  const hindrance = await hindranceNow();

  if (hindrance === undefined) {
    return undefined;
  }

  return hindrance === "switch_unknown" || hindrance === "authority_unknown"
    ? { paused: true }
    : await interruptReversal(records, hindrance);
}

async function inspect(
  step: ReversalStep,
  people: Pick<PeopleCorrection, "inspect"> | undefined,
): Promise<ReversalPart | { readonly decisions: readonly Decision[] }> {
  const { actingPerson, records } = step;
  const page = await records.read();

  if (!page || page.acting_profile_id !== actingPerson.personId) {
    return REFUSED;
  }

  if (page.refusal) {
    return page.refusal === "gone" || page.refusal === "replayed"
      ? REFUSED
      : await interruptReversal(records, page.refusal);
  }

  const hindered = await hinderedNow(step);

  if (hindered || !people) {
    return hindered ?? { paused: true };
  }

  const units = page.units.flatMap((unit) => ("code" in unit ? [] : [unit]));

  const checks =
    units.length === 0
      ? []
      : await people.inspect(
          {
            actingPerson,
            importId: page.import_id,
            reversalId: page.reversal_id,
          },
          units,
        );

  if (checks.length !== units.length) {
    throw new Error("unexpected_failure");
  }

  if (checks.some(({ answer }) => answer === "authority_lost")) {
    return await interruptReversal(records, "authority_lost");
  }

  if (checks.some(({ answer }) => answer === "paused")) {
    return { paused: true };
  }

  return {
    decisions: decisionsOf(
      page.units,
      new Map(units.map((unit, index) => [unit, checks[index]])),
    ),
  };
}

async function publish(
  step: ReversalStep,
  decisions: readonly Decision[],
): Promise<ReversalPart> {
  const hindered = await hinderedNow(step);

  if (hindered) {
    return hindered;
  }

  const answer = await step.records.record(decisions);

  if (!answer) {
    return REFUSED;
  }

  return answer.outcome === "abandoned"
    ? { stopped: STOPPED_AS[answer.code] }
    : { result: { processed: answer.processed }, hasNext: answer.has_next };
}

export async function prepareBatch(
  step: ReversalStep,
  people: Pick<PeopleCorrection, "inspect"> | undefined,
): Promise<ReversalPart> {
  const inspected = await step.underLease(
    async () => await inspect(step, people),
  );

  if (!("decisions" in inspected)) {
    return inspected;
  }

  await step.renew();

  return await step.underLease(
    async () => await publish(step, inspected.decisions),
  );
}
