import { DECIDED_TOGETHER } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { restrictionsBy } from "../issue-2560/memory-rights";
import { restores } from "./memory-plan";
import type { Plan, StagedRow } from "./memory-plan";

export interface AskingRow extends Pick<
  StagedRow,
  "planned" | "reason_code" | "decision" | "record_id" | "personRow"
> {
  readonly content: Pick<StagedRow["content"], "ordinal" | "effects">;
}

interface AskingPlan extends Pick<Plan, "content"> {
  readonly rows: ReadonlyMap<number, AskingRow>;
}

const mayAsk = ({ planned }: AskingRow) =>
  ["new", "fill_in", "no_change", "kept"].includes(planned);

const isOfSomebodyInAsym = (row: AskingRow) =>
  mayAsk(row) && row.planned !== "new";

const isChosenByStaff = ({ decision, reason_code: reason }: AskingRow) =>
  decision === "use_match" &&
  reason !== "address_from_service" &&
  reason !== DECIDED_TOGETHER;

const firstOf = ({ personRow, content }: AskingRow) =>
  personRow ?? content.ordinal;

const askedOfGroups = (
  plan: AskingPlan,
  counts: (row: AskingRow) => boolean,
) => {
  const asked = restrictionsBy(plan.content, plan.rows.values(), (row) =>
    counts(row) ? firstOf(row) : null,
  );

  return (row: AskingRow) => asked.get(firstOf(row)) ?? [];
};

export const askedOfNew = (plan: AskingPlan) => {
  const ofGroup = askedOfGroups(plan, mayAsk);

  return (row: AskingRow | undefined) =>
    row?.planned === "new" ? ofGroup(row) : [];
};

export const askedOfPeople = (
  plan: AskingPlan,
): ReadonlyMap<string, readonly string[]> => {
  const rows = [...plan.rows.values()];

  const restored = new Set(
    rows.flatMap((row) => (restores(row) ? [row.record_id] : [])),
  );

  const isOfRestored = (row: AskingRow) =>
    isOfSomebodyInAsym(row) && restored.has(row.record_id);

  const asked = new Map(
    restrictionsBy(plan.content, rows, (row) =>
      isOfRestored(row) || row.planned === "fill_in" || row.planned === "kept"
        ? row.record_id
        : null,
    ),
  );

  const ofOthers = askedOfGroups(
    plan,
    (row) => mayAsk(row) && !isChosenByStaff(row),
  );

  for (const row of rows) {
    const { record_id: person } = row;

    const others = ofOthers(row);

    if (person !== null && isOfRestored(row) && others.length > 0) {
      const known = asked.get(person) ?? [];
      asked.set(person, [...new Set([...known, ...others])].toSorted());
    }
  }

  return asked;
};
